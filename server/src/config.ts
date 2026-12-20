import { z } from 'zod'

export const loopback = '127.0.0.1'
export const echoPort = 4177

const config = z.object({
  HOST: z.literal(loopback).default(loopback),
  OPEN_GUARD_ECHO_TOKEN_FILE: z.string().optional(),
  PORT: z.string().regex(/^[1-9]\d{0,4}$/).default('3000').transform(Number).pipe(z.int().max(65535)),
})

export function readConfig(input: unknown) {
  const result = config.safeParse(input)
  if (!result.success) throw new Error('Expected HOST=127.0.0.1 and a PORT from 1 to 65535.')
  if (result.data.OPEN_GUARD_ECHO_TOKEN_FILE && result.data.PORT === echoPort) {
    throw new Error('PORT must differ from the configured local echo port.')
  }
  return { host: result.data.HOST, port: result.data.PORT }
}
