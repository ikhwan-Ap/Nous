import type { KnowledgeOverview } from '../knowledge/knowledge-overview.js';
import { mapOverviewToOrientationRecords } from './orientation-record-mapping.js';
import type { TaskRecordInput } from './task-context-limits.js';

export const TASK_RECORD_MAPPING_CONTRACT = 'context_task_record_mapping/v1' as const;

export type TaskRecordMappingInput = {
  lifecycleProjectId: string;
  overview: KnowledgeOverview;
};

export type TaskRecordMappingResult =
  | {
      ok: true;
      value: {
        contractVersion: typeof TASK_RECORD_MAPPING_CONTRACT;
        records: readonly TaskRecordInput[];
      };
    }
  | { ok: false; code: 'mapping_input_invalid' };

/**
 * Convert the accepted K4→orientation P2 mapping into task records. The
 * orientation mapper remains the single authority/identity validator; this
 * boundary adds only the task compiler's explicit current-state field.
 */
export function mapOverviewToTaskRecords(
  input: TaskRecordMappingInput,
): TaskRecordMappingResult {
  const mapped = mapOverviewToOrientationRecords(input);
  if (!mapped.ok) return { ok: false, code: 'mapping_input_invalid' };

  return {
    ok: true,
    value: {
      contractVersion: TASK_RECORD_MAPPING_CONTRACT,
      records: mapped.value.records.map((record) => ({
        ...record,
        state: 'current' as const,
      })),
    },
  };
}
