import { join } from "node:path";
import { Language, type Node, Parser } from "web-tree-sitter";

/**
 * The vendored bash grammar. A binary file in this repository replaces the
 * native grammar package, which carries six platform prebuilds. See
 * docs/adr/0001-tree-sitter-command-decomposer.md.
 */
const GRAMMAR_FILE = join(import.meta.dirname, "vendor/tree-sitter-bash.wasm");

/**
 * The node types that run a program. A plain `command` names its program in a
 * `name` field. A declaration such as `export` and an `unset` name theirs with
 * a grammar keyword, so they carry no such field.
 */
const COMMAND_NODES = ["command", "declaration_command", "unset_command"];

/** The node types that send a stream somewhere, each its own snippet. */
const REDIRECT_NODES = ["file_redirect", "heredoc_redirect", "herestring_redirect"];

/**
 * The parts of a redirect that are neither its target nor its shell operator.
 * A descriptor rides in the snippet already, and a heredoc body is data.
 */
const REDIRECT_EXTRAS: ReadonlySet<string> = new Set([
  "file_descriptor",
  "heredoc_body",
  "heredoc_end",
]);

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
 * Load the parser once per process. The research notes measured 11 ms here and
 * 15 us per later parse, so a session that runs no bash call pays nothing.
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

/** Drop the quotes around a quote form that the parser left as one leaf. */
function stripDelimiters(node: Node): string {
  return QUOTED.has(node.type) ? node.text.replace(/^[^'"]*['"]|['"]$/g, "") : node.text;
}

/**
 * Render one value as the shell passes it on, with the quoting removed. The
 * gap between two children is copied from the source, so the spacing inside an
 * array or a brace form survives. A substitution keeps its own text, because
 * its inside is a separate snippet.
 */
function render(node: Node): string {
  if (SUBSTITUTIONS.has(node.type)) return node.text;

  // A double-quoted string keeps its named children only, which drops the two
  // quote characters. Every other node keeps the unnamed ones too, so a `=`
  // inside an assignment survives.
  const parts = node.type === "string" ? node.namedChildren : node.children;
  const first = parts[0];
  if (first === undefined) return stripDelimiters(node);

  let text = "";
  let at = first.startIndex;
  for (const part of parts) {
    text += node.text.slice(at - node.startIndex, part.startIndex - node.startIndex);
    text += render(part);
    at = part.endIndex;
  }
  return text;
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
 * The program one command node runs. A name that is not a literal word defeats
 * every static parser, so it is denied. `IFS=X; cmd=lsXal; $cmd` lands there.
 */
function programName(node: Node): string {
  if (node.type !== "command") {
    // A declaration keyword such as `export` is literal by construction, so
    // the grammar matched the word itself.
    const keyword = node.children.find((child) => !child.isNamed);
    if (keyword !== undefined) return keyword.text;
  }

  const name = node.childForFieldName("name");
  const word = name?.namedChildren[0];
  if (word === undefined || word.type !== "word") {
    throw new CommandError(
      `pi-permissions denied bash: the program name "${name?.text ?? node.text}" is not a ` +
        `literal word, so the permission system cannot tell which program runs.`,
    );
  }

  if (UNPARSED_NAMES.has(word.text)) {
    throw new CommandError(
      `pi-permissions denied bash: "${word.text}" runs a string that the permission system ` +
        `never reads. Run the command itself instead.`,
    );
  }
  return word.text;
}

/**
 * The snippet of one command node, which is the program name and its
 * arguments. A plain command keeps its `argument` children only, so an
 * environment prefix drops here. A declaration keeps every named child, so the
 * assignment it carries stays visible to a rule.
 */
function commandSnippet(node: Node): string {
  const args = node.type === "command" ? node.childrenForFieldName("argument") : node.namedChildren;
  for (const arg of args) rejectExpansion(arg, "the argument");
  return [programName(node), ...args.map((arg) => render(arg))].join(" ");
}

/** The snippet of one redirect, which is the shell operator plus its target. */
function redirectSnippet(node: Node): string {
  // The shell operator is the one unnamed child. A descriptor joins it, so
  // `2>` and `>` stay apart. The target is the destination, or the delimiter
  // of a heredoc, or the word of a herestring.
  const operator = node.children.find((child) => !child.isNamed);
  const descriptor = node.namedChildren.find((child) => child.type === "file_descriptor");
  const target =
    node.childForFieldName("destination") ??
    node.namedChildren.find((child) => !REDIRECT_EXTRAS.has(child.type));

  // No shape of the grammar lacks the operator. A future one keeps its whole
  // text, so a rule still sees every character.
  if (operator === undefined) return node.text;

  const head = `${descriptor?.text ?? ""}${operator.text}`;
  if (target === undefined) return head;
  rejectExpansion(target, "the redirect target");

  // A duplication such as `2>&1` names a descriptor, not a file, so it stays
  // in the spelling a rule author writes.
  return operator.text.endsWith("&") ? `${head}${render(target)}` : `${head} ${render(target)}`;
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

    const commands = root.descendantsOfType(COMMAND_NODES);
    const redirects = root.descendantsOfType(REDIRECT_NODES);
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
