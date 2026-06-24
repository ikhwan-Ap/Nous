export type GateType = 'READ_CONTEXT' | 'WRITE_TASK' | 'WRITE_DECISION' | 'WRITE_HERMES';

export type CommandContext = {
  chatId: number | string | undefined;
  text: string;
};

export type CommandResult = {
  name: string;
  answer: string;
  detail: string;
  status?: string;
  gateType?: GateType;
  audit?: boolean;
};

export type CommandHandler = (context: CommandContext) => Promise<CommandResult | null> | CommandResult | null;

export async function resolveCommand(commands: CommandHandler[], context: CommandContext): Promise<CommandResult | null> {
  for (const command of commands) {
    const result = await command(context);
    if (result) return result;
  }
  return null;
}
