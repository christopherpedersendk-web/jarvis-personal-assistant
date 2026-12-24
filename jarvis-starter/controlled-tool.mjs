import { requireCloudProvider } from './privacy.mjs';
import {enforceResearchBoundary} from './research-boundary.mjs';
import { assertToolPolicy } from './tool-policy.mjs';
// Capture the generation before any awaited journal write. A stop/resume
// during durable admission must not authorize the previously queued action.
export async function invokeControlledTool({ control, journal, mutatingTools, call, args, handler, channel }) {
  assertToolPolicy(call.name);
  const scope = control.current();
  control.assertAllowed(scope);
  enforceResearchBoundary(control,scope,call.name,mutatingTools.has(call.name));
  const guarded = (...parameters) => {
    control.assertAllowed(scope);
    // The local chat path has no model tools. A prior cloud turn may still be awaiting admission.
    try { requireCloudProvider(); }
    catch (error) { error.noActionTaken = true; throw error; }
    enforceResearchBoundary(control,scope,call.name,mutatingTools.has(call.name));
    return handler(...parameters);
  };
  if (!mutatingTools.has(call.name)) {
    const result = await guarded(call.name, args, { channel });
    // A slow read from an old generation must not feed a resumed conversation.
    control.assertAllowed(scope);
    return result;
  }
  return journal.invoke(call, args, guarded, channel);
}
