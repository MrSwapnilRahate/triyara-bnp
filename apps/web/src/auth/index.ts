import { createInMemoryRateLimiter, isRole, verifyPassword } from '@triyara/auth'
import { userRepository } from '@triyara/db'
import { logger } from '@triyara/lib'
import NextAuth, { CredentialsSignin } from 'next-auth'
import Credentials from 'next-auth/providers/credentials'
import { z } from 'zod'

import { authConfig } from './config'
import { jwtCallback } from './jwt-callback'

const credentialsSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1),
})

// Brute-force protection per email (single-instance; swap for Redis in production).
const loginLimiter = createInMemoryRateLimiter(5, 15 * 60 * 1000)

/**
 * Refused for trying too often, as opposed to for being wrong.
 *
 * Carried as its own code so the sign-in form can say so. Returning `null`
 * here, as every other refusal does, told the person "Invalid email or
 * password" - which, for someone whose password is perfectly correct, is both
 * untrue and the worst possible advice: they retry, and every retry extends
 * the window they are waiting on.
 *
 * The code reaches the browser, so it must not reveal anything. This one does
 * not: the limiter is keyed on the address before the user is looked up, so an
 * address that has no account is throttled exactly like one that does.
 */
class TooManyAttempts extends CredentialsSignin {
  override code = 'too_many_attempts'
}

export const { handlers, auth, signIn, signOut } = NextAuth({
  ...authConfig,
  providers: [
    Credentials({
      credentials: { email: {}, password: {} },
      async authorize(raw) {
        const parsed = credentialsSchema.safeParse(raw)
        if (!parsed.success) return null
        const { email, password } = parsed.data

        const key = email.toLowerCase()

        // Asked without recording. Recording here would mean every refused
        // retry pushed the window forward, so somebody who kept trying held
        // their own block open indefinitely and the fifteen minutes never
        // elapsed for them.
        if (!loginLimiter.peek(key).allowed) {
          logger.warn({ email }, 'Login rate limit exceeded')
          throw new TooManyAttempts()
        }

        const user = await userRepository.findByEmail(email)
        // Counted even though there is no account, so the limiter cannot be
        // used to tell which addresses are registered.
        if (!user || user.status !== 'ACTIVE') {
          loginLimiter.record(key)
          return null
        }

        const valid = await verifyPassword(password, user.passwordHash)
        if (!valid) {
          loginLimiter.record(key)
          return null
        }

        // Only failures are counted, so the budget is spent by guessing and not
        // by signing in. Without this the five attempts were five sign-ins
        // rather than five failures: somebody signing in from a second device,
        // or after clearing cookies, spent an attacker's allowance and was
        // locked out of their own account for a quarter of an hour. Clearing
        // takes nothing away - whoever reaches this line has the password.
        loginLimiter.reset(key)

        await userRepository.markLogin(user.id)
        const roles = user.roles.map((r) => r.role.name).filter(isRole)

        return {
          id: user.id,
          email: user.email,
          name: user.name,
          organizationId: user.organizationId,
          roles,
          // Null for internal staff, which is everyone today.
          accountId: user.accountId ?? null,
        }
      },
    }),
  ],
  callbacks: { ...authConfig.callbacks, jwt: jwtCallback },
})
