import { existsSync, readFileSync, writeFileSync } from 'fs';
import { join } from 'path';
import { createActor, createMachine } from 'xstate';

export type GateOptions = {
  persistPath?: string;
};

export function createHermesGate(options: GateOptions = {}) {
  const gateMachine = createMachine({
    id: 'hermesGate',
    initial: 'developmentTrial',
    states: {
      developmentTrial: {
        on: {
          READ_STATUS: 'developmentTrial',
          READ_CONTEXT: 'developmentTrial',
          WRITE_TASK: 'developmentTrial',
          WRITE_DECISION: 'reviewRequired',
          HIGH_RISK: 'blocked',
        },
      },
      reviewRequired: {
        on: {
          REVIEWED: 'developmentTrial',
          HIGH_RISK: 'blocked',
        },
      },
      blocked: {
        on: {
          RESET_TO_TRIAL: 'developmentTrial',
        },
      },
    },
  });

  let snapshot: unknown = undefined;
  if (options.persistPath && existsSync(options.persistPath)) {
    try {
      snapshot = JSON.parse(readFileSync(options.persistPath, 'utf8'));
    } catch { snapshot = undefined; }
  }

  const actor = snapshot
    ? createActor(gateMachine, { snapshot: snapshot as never })
    : createActor(gateMachine);
  actor.start();

  if (options.persistPath) {
    const persistPath = options.persistPath;
    actor.subscribe(() => {
      try {
        const persisted = actor.getPersistedSnapshot();
        writeFileSync(persistPath, JSON.stringify(persisted), 'utf8');
      } catch { }
    });
  }

  return actor;
}

export function defaultGatePersistPath(hermesRoot: string): string {
  return join(hermesRoot, 'data', 'hermes_gate_state.json');
}
