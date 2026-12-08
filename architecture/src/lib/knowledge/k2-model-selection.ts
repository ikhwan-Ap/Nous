export const K2_MODEL_SELECTION_CONTRACT_VERSION = 'k2_model_selection/v1' as const;

export const K2_MODEL_SELECTION_ADAPTERS = ['jev', 'grok-build', 'cursor-agent'] as const;
export type K2ModelSelectionAdapter = (typeof K2_MODEL_SELECTION_ADAPTERS)[number];

export const CHOICE_REASON_CODES = [
  'operator_env_override',
  'operator_selected_model',
  'advertised_fast_default',
  'static_safe_default',
] as const;
export type ChoiceReasonCode = (typeof CHOICE_REASON_CODES)[number];

export type K2ModelSelectionInput = {
  adapter: K2ModelSelectionAdapter;
  envModel?: string | undefined;
  operatorModel?: string | undefined;
  advertisedFastDefault?: string | undefined;
};

export type K2ModelSelection = Readonly<{
  modelId: string;
  choiceReasonCode: ChoiceReasonCode;
}>;

const MODEL_ID_RE = /^[A-Za-z0-9_.:-]{1,80}$/;

const STATIC_SAFE_DEFAULTS: Readonly<Record<K2ModelSelectionAdapter, string>> = Object.freeze({
  jev: 'system-one',
  'grok-build': 'grok-code-fast-1',
  'cursor-agent': 'composer-1',
});

function nonEmptyTrimmed(value: string | undefined): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function validSingleModel(value: string): string {
  if (!MODEL_ID_RE.test(value) || /[\s,]/.test(value)) {
    throw new Error('binding_unconfigured');
  }
  return value;
}

/**
 * Confined K2 model selector. Chooses strictly from operator-declared model IDs
 * or checked-in static safe defaults with zero network calls or discovery.
 */
export function selectK2Model(input: K2ModelSelectionInput): K2ModelSelection {
  if (!input || !(K2_MODEL_SELECTION_ADAPTERS as readonly string[]).includes(input.adapter)) {
    throw new Error('binding_unconfigured');
  }

  const fromEnv = nonEmptyTrimmed(input.envModel);
  if (fromEnv !== undefined) {
    return Object.freeze({
      modelId: validSingleModel(fromEnv),
      choiceReasonCode: 'operator_env_override',
    });
  }

  const fromOperator = nonEmptyTrimmed(input.operatorModel);
  if (fromOperator !== undefined) {
    return Object.freeze({
      modelId: validSingleModel(fromOperator),
      choiceReasonCode: 'operator_selected_model',
    });
  }

  const fromAdvertised = nonEmptyTrimmed(input.advertisedFastDefault);
  if (fromAdvertised !== undefined) {
    return Object.freeze({
      modelId: validSingleModel(fromAdvertised),
      choiceReasonCode: 'advertised_fast_default',
    });
  }

  return Object.freeze({
    modelId: STATIC_SAFE_DEFAULTS[input.adapter],
    choiceReasonCode: 'static_safe_default',
  });
}
