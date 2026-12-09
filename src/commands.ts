import { join } from "node:path";
import { Language, type Node, Parser } from "web-tree-sitter";

/**
 * The vendored bash grammar. A binary file in this repository replaces the
 * native grammar package, which carries six platform prebuilds. See
 * docs/adr/0001-tree-sitter-command-decomposer.md.
 */
const GRAMMAR_FILE = join(import.meta.dirname, "vendor/tree-sitter-bash.wasm");

/** The three names whose argument the parser never reads. */
const UNPARSED_NAMES: ReadonlySet<string> = new Set(["eval", "source", "."]);

/** The node types that hold a value only the running shell knows. */
const EXPANSIONS: ReadonlySet<string> = new Set([
  "expansion",
  "simple_expansion",
  "arithmetic_expansion",
]);

/** A nested command is its own snippet, so its inside is not read twice. */
const SUBSTITUTIONS: ReadonlySet<string> = new Set([
  "command_substitution",
  "process_substitution",
]);

/** The quote forms whose delimiters a snippet drops. */
const QUOTED: ReadonlySet<string> = new Set(["string", "raw_string", "ansi_c_string"]);

/**
 * A built-in deny, which no rule and no setting switches off. The parse found
 * something the permission system cannot read, so the call must not run.
 */
export class CommandError extends Error {}

let parser: Promise<Parser> | undefined;

/**
 * Load the parser once per process. The research ticket measured 11 ms here
 * and 15 us per later parse, so this cost is paid on the first bash call.
 */
function loadParser(): Promise<Parser> {
  parser ??= (async () => {
    await Parser.init();
    const bash = await Language.load(GRAMMAR_FILE);
    const loaded = new Parser();
    loaded.setLanguage(bash);
    return loaded;
  })();
  return parser;
}

/** Drop the delimiters of a quote form, which the shell drops too. */
function stripDelimiters(node: Node): string {
  return QUOTED.has(node.type) ? node.text.replace(/^[^'"]*['"]|['"]$/g, "") : node.text;
}

/**
 * Render one argument as the shell passes it on, with the quoting removed. A
 * substitution keeps its own text, because its inside is a separate snippet.
 */
function render(node: Node): string {
  if (SUBSTITUTIONS.has(node.type)) return node.text;
  if (node.namedChildren.length === 0) return stripDelimiters(node);
  return node.namedChildren.map(render).join("");
}

/**
 * Throw when a value holds an expansion the permission system cannot resolve.
 * The walk stops at a substitution, whose nested command is its own snippet.
 */
function rejectExpansion(node: Node, where: string): void {
  if (EXPANSIONS.has(node.type)) {
    throw new CommandError(
      `pi-permissions denied bash: ${where} "${node.text}" holds an unresolved expansion. ` +
        `Resend the call with the value written out.`,
    );
  }
  if (SUBSTITUTIONS.has(node.type)) return;
  for (const child of node.namedChildren) rejectExpansion(child, where);
}

/**
 * The snippet of one command node, which is the program name and its
 * arguments. A `variable_assignment` child is no argument, so an environment
 * prefix drops here.
 */
function commandSnippet(node: Node): string {
  const name = node.childForFieldName("name");
  const word = name?.namedChildren[0];

  // A name that is not a literal word defeats every static parser, so it is
  // denied. `IFS=X; cmd=lsXal; $cmd` lands here.
  if (name === null || word === undefined || word.type !== "word") {
    throw new CommandError(
      `pi-permissions denied bash: the program name "${name?.text ?? "(absent)"}" is not a ` +
        `literal word, so the permission system cannot tell which program runs.`,
    );
  }

  if (UNPARSED_NAMES.has(word.text)) {
    throw new CommandError(
      `pi-permissions denied bash: "${word.text}" runs a string that the permission system ` +
        `never reads. Run the command itself instead.`,
    );
  }

  const args = node.childrenForFieldName("argument");
  for (const arg of args) rejectExpansion(arg, "the argument");
  return [word.text, ...args.map(render)].join(" ");
}

/** The snippet of one redirect, which is the operator plus its target. */
function redirectSnippet(node: Node): string {
  // The operator is the one unnamed token, and the target is the destination
  // field. A heredoc names its delimiter instead, and its body is data.
  const operator = node.children.find((child) => !child.isNamed);
  const target =
    node.childForFieldName("destination") ?? node.descendantsOfType("heredoc_start")[0];
  if (operator === undefined || target === undefined) {
    throw new CommandError(
      `pi-permissions denied bash: the redirect "${node.text}" did not decompose.`,
    );
  }
  rejectExpansion(target, "the redirect target");
  return `${operator.text} ${render(target)}`;
}

/**
 * Decompose one command value into its snippets. A compound command, a nested
 * command inside `$( )`, a backtick pair, or `<( )`, and every redirect each
 * reach a rule on their own.
 *
 * Every throw here is a built-in deny. A parse error throws too, because a
 * command the permission system cannot read must never run.
 */
export async function snippetsOf(command: string): Promise<string[]> {
  const tree = (await loadParser()).parse(command);
  try {
    const root = tree?.rootNode;
    if (root === undefined || root.hasError) {
      throw new CommandError(
        `pi-permissions denied bash: the command did not parse, so the permission system cannot ` +
          `tell what it runs.`,
      );
    }

    const commands = root.descendantsOfType("command");
    const redirects = root.descendantsOfType(["file_redirect", "heredoc_redirect"]);
    return [
      ...commands.map((node) => commandSnippet(node)),
      ...redirects.map((node) => redirectSnippet(node)),
    ];
  } finally {
    // The tree lives in the WASM heap, which no garbage collector reaches. A
    // hook that runs on every tool call must free it here.
    tree?.delete();
  }
}
