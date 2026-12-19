import { z } from 'zod'

export const loopback = '127.0.0.1'

const config = z.object({
  HOST: z.literal(loopback).default(loopback),
  PORT: z.string().regex(/^[1-9]\d{0,4}$/).default('3000').transform(Number).pipe(z.int().max(65535)),
})

export function readConfig(input: unknown) {
  const result = config.safeParse(input)
  if (!result.success) throw new Error('Expected HOST=127.0.0.1 and a PORT from 1 to 65535.')
  return { host: result.data.HOST, port: result.data.PORT }
}
