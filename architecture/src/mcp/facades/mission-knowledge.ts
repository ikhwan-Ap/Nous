/**
 * The one place a classifying facade asks for validated project knowledge.
 *
 * Both live `classifyMission` consumers — `authorize_action` mission mode and
 * `route_request` detect mode — need the identical call, and duplicating it
 * would mean two chances for one of them to drift into calling the resolver
 * unguarded. There is exactly one guarded call site, and it is here.
 *
 * IT IS FAIL-SOFT BY CONSTRUCTION. A verdict surface that could be crashed by a
 * file on disk, or by an injected resolver, would be a worse failure than any
 * advisory it might have carried. Anything thrown becomes `undefined`, which is
 * precisely the value both consumers passed before this seam existed — so the
 * failure mode is the pre-existing deterministic classification, byte for byte.
 *
 * IT VALIDATES NOTHING, ON PURPOSE. The classifier already owns a total
 * validator over the closed advisory vocabulary and refuses anything outside it,
 * including hostile getters and revoked proxies. A second validator here would
 * be a second copy of that law, free to drift into accepting something the
 * classifier rejects. This function's whole job is to obtain a value safely and
 * hand it over unexamined.
 */

import type { McpHandlerContext } from '../handler-context.js';
import { resolveMissionKnowledgeAdvisory } from '../../lib/knowledge/orientation-advisory.js';
import type { MissionKnowledgeAdvisory } from '../../lib/tools/mission-classifier.js';

/**
 * Resolve the bounded mission knowledge advisory for a classifying call.
 *
 * Returns `undefined` whenever knowledge was not sought or could not be had.
 * Default-off lives inside the resolver: without its explicit env flag it reads
 * nothing at all, so the common path performs no file access.
 */
export function missionKnowledgeAdvisoryFor(
  ctx: McpHandlerContext,
): MissionKnowledgeAdvisory | undefined {
  const resolve = ctx.resolveMissionKnowledgeAdvisory ?? resolveMissionKnowledgeAdvisory;
  try {
    return resolve({ nousRoot: ctx.nousRoot, projectSlug: ctx.projectSlug });
  } catch {
    // Knowledge that cannot be obtained safely is not knowledge. The
    // deterministic verdict stands exactly as it would have without this seam.
    return undefined;
  }
}
