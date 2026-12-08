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

        if (!loginLimiter.check(key).allowed) {
          logger.warn({ email }, 'Login rate limit exceeded')
          throw new TooManyAttempts()
        }

        const user = await userRepository.findByEmail(email)
        if (!user || user.status !== 'ACTIVE') return null

        const valid = await verifyPassword(password, user.passwordHash)
        if (!valid) return null

        // The budget exists to stop guessing, and this was not a guess. Without
        // this, the five attempts were five sign-ins rather than five failures:
        // somebody who signed in from a second device, or after clearing
        // cookies, spent the same allowance as an attacker and was locked out
        // of their own account for a quarter of an hour. Clearing on success is
        // what makes the limit count only what it is meant to count, and it
        // takes nothing away - an attacker who reaches this line already has
        // the password.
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
