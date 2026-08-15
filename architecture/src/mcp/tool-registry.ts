import type {
  McpToolArgs,
  McpToolHandler,
} from './handler-context.js';

export type McpToolRegistry = Readonly<
  Record<string, McpToolHandler>
>;

export function createToolRegistry(
  schemas: readonly { name: string }[],
  handlers: Readonly<Record<string, McpToolHandler>>,
): McpToolRegistry {
  const schemaNames = schemas.map((schema) => schema.name);
  const schemaSet = new Set(schemaNames);
  const duplicates = schemaNames.filter(
    (name, index) => schemaNames.indexOf(name) !== index,
  );
  const missing = schemaNames.filter(
    (name) => !Object.prototype.hasOwnProperty.call(handlers, name),
  );
  const extra = Object.keys(handlers).filter(
    (name) => !schemaSet.has(name),
  );
  const errors = [
    duplicates.length
      ? `duplicate schemas: ${[...new Set(duplicates)].sort().join(', ')}`
      : '',
    missing.length
      ? `missing handlers: ${missing.sort().join(', ')}`
      : '',
    extra.length
      ? `extra handlers: ${extra.sort().join(', ')}`
      : '',
  ].filter(Boolean);

  if (errors.length) {
    throw new Error(`MCP tool registry drift (${errors.join('; ')})`);
  }

  return Object.freeze(Object.fromEntries(
    schemaNames.map((name) => [name, handlers[name]]),
  ));
}

export async function dispatchRegisteredTool(
  registry: McpToolRegistry,
  name: string,
  args: McpToolArgs,
): Promise<unknown> {
  if (!Object.prototype.hasOwnProperty.call(registry, name)) {
    throw new Error(`unknown tool: ${name}`);
  }
  return registry[name](args);
}
