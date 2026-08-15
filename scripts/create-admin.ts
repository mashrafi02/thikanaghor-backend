/**
 * Interactive account creation.
 *
 *   npm run create:admin
 *
 * Kept out of the seed on purpose. A seed runs unattended, and an unattended script
 * that sets a password sets a *known* password — which is exactly the thing that ends
 * up shipped to production. This one only ever runs when a human runs it, and it
 * never echoes or logs the password.
 *
 * If the email already exists it offers a password reset instead, which doubles as
 * the account-recovery path.
 */
import { createInterface, type Interface } from 'node:readline';
import { prisma } from '../src/config/prisma.js';
import {
  hashPassword,
  PASSWORD_MAX_LENGTH,
  PASSWORD_MIN_LENGTH,
} from '../src/utils/password.js';

// ── prompting ────────────────────────────────────────────────────────────────

interface MutableInterface extends Interface {
  _writeToOutput?: (text: string) => void;
  output?: NodeJS.WritableStream;
}

/**
 * Asks questions one at a time, hiding the password while it is typed.
 *
 * Two implementations, because readline behaves very differently depending on what
 * stdin is. With a TTY it can mask input. With a pipe it emits `close` the moment
 * the stream ends — which, since a piped script writes all its lines at once, kills
 * the interface before the second question is asked. So piped input is read up front
 * and answered from a queue instead.
 */
interface Prompter {
  ask: (question: string) => Promise<string>;
  setMuted: (muted: boolean) => void;
  close: () => void;
}

function createInteractivePrompter(): Prompter {
  const rl = createInterface({
    input: process.stdin,
    output: process.stdout,
    terminal: true,
  }) as MutableInterface;

  let muted = false;

  // readline has no built-in masked input, so intercept its writer. While muted it
  // emits nothing at all rather than asterisks, which also hides the length.
  rl._writeToOutput = (text: string) => {
    if (!muted) {
      rl.output?.write(text);
      return;
    }
    if (text.includes('\n')) rl.output?.write('\n');
  };

  return {
    ask: (question) =>
      new Promise((resolve) => {
        // `rl.question` writes its prompt through `_writeToOutput` too, so while muted
        // the mask swallowed the question itself — the password prompt simply never
        // appeared and an empty answer failed validation with no visible cause. The
        // prompt is therefore written directly, and readline is asked with an empty
        // query so only the typed characters are hidden.
        if (muted) {
          rl.output?.write(question);
          rl.question('', (answer) => resolve(answer.trim()));
          return;
        }
        rl.question(question, (answer) => resolve(answer.trim()));
      }),
    setMuted: (value) => {
      muted = value;
    },
    close: () => {
      rl.close();
    },
  };
}

async function createPipedPrompter(): Promise<Prompter> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) {
    chunks.push(Buffer.from(chunk as Buffer));
  }

  const answers = Buffer.concat(chunks).toString('utf8').split(/\r?\n/);
  let index = 0;

  return {
    ask: (question) => {
      process.stdout.write(question);
      const answer = answers[index++] ?? '';
      // Echo a newline so piped runs still produce readable transcript output.
      process.stdout.write('\n');
      return Promise.resolve(answer.trim());
    },
    // Nothing is echoed for piped input, so there is nothing to mask.
    setMuted: () => undefined,
    close: () => undefined,
  };
}

function createPrompter(): Promise<Prompter> {
  return process.stdin.isTTY === true
    ? Promise.resolve(createInteractivePrompter())
    : createPipedPrompter();
}

// ── validation ───────────────────────────────────────────────────────────────

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const WEAK_PASSWORDS = new Set([
  'password1234',
  '123456789012',
  'qwertyuiop12',
  'adminadmin12',
]);

function validatePassword(password: string): string | null {
  if (password.length < PASSWORD_MIN_LENGTH) {
    return `Password must be at least ${PASSWORD_MIN_LENGTH} characters.`;
  }
  if (password.length > PASSWORD_MAX_LENGTH) {
    return `Password must be at most ${PASSWORD_MAX_LENGTH} characters.`;
  }
  if (WEAK_PASSWORDS.has(password.toLowerCase())) {
    return 'That password is too common. Choose something else.';
  }
  if (/^(.)\1+$/.test(password)) {
    return 'Password cannot be a single repeated character.';
  }
  return null;
}

// ── main ─────────────────────────────────────────────────────────────────────

async function main(): Promise<void> {
  const prompt = await createPrompter();

  try {
    console.log('\n─── ThikanaGhor · account setup ───\n');

    const email = (await prompt.ask('Email: ')).toLowerCase();
    if (!EMAIL_PATTERN.test(email)) {
      console.error('\nThat does not look like an email address.');
      process.exitCode = 1;
      return;
    }

    const existing = await prisma.user.findUnique({ where: { email } });

    if (existing) {
      const answer = (
        await prompt.ask(
          `\nAn account for ${email} already exists. Reset its password? (y/N): `,
        )
      ).toLowerCase();

      if (answer !== 'y' && answer !== 'yes') {
        console.log('Cancelled. Nothing was changed.');
        return;
      }
    }

    const name = existing ? existing.name : await prompt.ask('Display name: ');
    if (!name) {
      console.error('\nDisplay name cannot be empty.');
      process.exitCode = 1;
      return;
    }

    prompt.setMuted(true);
    const password = await prompt.ask(
      `Password (min ${String(PASSWORD_MIN_LENGTH)} chars, not shown): `,
    );
    const confirm = await prompt.ask('Confirm password: ');
    prompt.setMuted(false);

    const problem = validatePassword(password);
    if (problem) {
      console.error(`\n${problem}`);
      process.exitCode = 1;
      return;
    }
    if (password !== confirm) {
      console.error('\nPasswords do not match.');
      process.exitCode = 1;
      return;
    }

    const passwordHash = await hashPassword(password);
    const now = new Date();

    if (existing) {
      await prisma.$transaction([
        prisma.user.update({
          where: { id: existing.id },
          data: {
            passwordHash,
            passwordChangedAt: now,
            failedAttempts: 0,
            lockedUntil: null,
          },
        }),
        // A password reset must not leave old sessions alive.
        prisma.session.updateMany({
          where: { userId: existing.id, revokedAt: null },
          data: { revokedAt: now },
        }),
      ]);
      console.log(`\nPassword updated for ${email}. All existing sessions were revoked.\n`);
    } else {
      await prisma.user.create({
        data: { email, name, passwordHash, passwordChangedAt: now },
      });
      console.log(`\nAccount created for ${email}.\n`);
    }
  } finally {
    prompt.close();
    await prisma.$disconnect();
  }
}

main().catch((error: unknown) => {
  console.error('\nAccount setup failed:', error);
  process.exitCode = 1;
});
