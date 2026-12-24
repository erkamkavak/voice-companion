import type { scopeThreadRef } from "@t3tools/client-runtime/environment";

import type { VisibleThread } from "./chats";

// T3 Code versions keep these types in different places, and voice has to build with all of them.
// So take them from what uses them, and never import from @t3tools/contracts.

export type ScopedThreadRef = ReturnType<typeof scopeThreadRef>;
export type ModelSelection = VisibleThread["modelSelection"];
export type RuntimeMode = VisibleThread["runtimeMode"];
