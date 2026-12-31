import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
// pi ships this faux provider for its own tests, and the package root
// re-exports no name for it. So the fixture reads the file itself.
import {
  fauxAssistantMessage,
  fauxProvider,
  fauxToolCall,
} from "../../../node_modules/@earendil-works/pi-coding-agent/node_modules/@earendil-works/pi-ai/dist/providers/faux.js";

export const FAUX_PROVIDER = "faux";
export const FAUX_MODEL = "faux-1";

/** The file the scripted `read` call names. The test sets it per run. */
const ENV_READ_PATH = "PI_PERMISSIONS_TEST_READ_PATH";

/**
 * A provider that answers the prompt with one scripted `read` call and then
 * stops. It reaches no network, so the test runs offline.
 */
export default function (pi: ExtensionAPI) {
  const path = process.env[ENV_READ_PATH];
  if (path === undefined) throw new Error(`the faux provider needs ${ENV_READ_PATH}`);

  const faux = fauxProvider({ api: FAUX_PROVIDER, provider: FAUX_PROVIDER });
  faux.setResponses([
    fauxAssistantMessage(fauxToolCall("read", { path }), { stopReason: "toolUse" }),
    fauxAssistantMessage("done"),
  ]);
  pi.registerProvider(faux.provider);
}
