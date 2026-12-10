/**
 * Enregistrement des outils MCP : validation zod, dépendances chargées à la demande, et réponses
 * TOUJOURS passées au masquage des secrets (y compris les messages d'erreur).
 */
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import type { z } from 'zod'
import type { Redactor } from '../core/redact.js'
import { ConfigError, EbayApiError, errorMessage, NotLoggedInError, UserInputError } from '../errors.js'
import type { Deps } from '../listings/deps.js'

export interface ToolSpec<S extends z.ZodRawShape> {
  title: string
  description: string
  inputSchema: S
  readOnly?: boolean
  /** Écriture non destructive (ex. création d'un lien d'envoi) : par défaut, toute écriture est marquée destructive. */
  destructive?: boolean
}

/** Résultat d'outil accompagné d'images (miniatures de photos), chacune précédée de son libellé. */
export class ToolResultWithImages {
  constructor(
    readonly value: unknown,
    readonly images: Array<{ label: string; data: string; mimeType: string }>
  ) {}
}

type Handler<S extends z.ZodRawShape> = (deps: Deps, args: z.objectOutputType<S, z.ZodTypeAny>) => Promise<unknown>

export class ToolRegistrar {
  readonly names: string[] = []

  constructor(
    private readonly server: McpServer,
    private readonly getDeps: () => Promise<Deps>,
    private readonly redactor: Redactor
  ) {}

  private reply(value: unknown, isError = false): CallToolResult {
    if (value instanceof ToolResultWithImages) {
      const first = this.reply(value.value)
      const images = value.images.flatMap((img) => [
        { type: 'text' as const, text: this.redactor.redact(img.label) },
        { type: 'image' as const, data: img.data, mimeType: img.mimeType }
      ])
      return { content: [...first.content, ...images] }
    }
    const safe = this.redactor.redactDeep(value)
    const text = typeof safe === 'string' ? safe : JSON.stringify(safe, null, 2)
    return { content: [{ type: 'text', text: this.redactor.redact(text) }], ...(isError ? { isError: true } : {}) }
  }

  tool<S extends z.ZodRawShape>(name: string, spec: ToolSpec<S>, handler: Handler<S>): void {
    this.names.push(name)
    this.server.registerTool(
      name,
      {
        title: spec.title,
        description: spec.description,
        inputSchema: spec.inputSchema,
        annotations: {
          title: spec.title,
          readOnlyHint: spec.readOnly === true,
          destructiveHint: spec.readOnly !== true && spec.destructive !== false,
          idempotentHint: spec.readOnly === true,
          openWorldHint: true
        }
      },
      (async (args: unknown) => {
        try {
          const deps = await this.getDeps()
          return this.reply(await handler(deps, args as z.objectOutputType<S, z.ZodTypeAny>))
        } catch (err) {
          return this.reply(describeError(err), true)
        }
      }) as never
    )
  }
}

export function describeError(err: unknown): string {
  const message = errorMessage(err)
  if (err instanceof UserInputError || err instanceof ConfigError || err instanceof NotLoggedInError) return message
  if (err instanceof EbayApiError) return `eBay a refusé la demande : ${message}`
  return `Erreur inattendue : ${message}`
}
