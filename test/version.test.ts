// Steadfast's version, which an eval's results carry (decision 0018), is package.json's.
import { readFileSync } from 'node:fs';
import { inMemoryPersistence } from '@kylewillett/troupe/persistence';
import { createTestKit } from '@kylewillett/troupe/testkit';
import { describe, expect, it } from 'vitest';
import { agent, type RunEvent } from '../src/index.ts';
import { say, scriptedModel } from '../src/testkit/index.ts';
import { VERSION } from '../src/version.js';
import { root } from './helpers/exports.js';

describe('VERSION', () => {
  it('is package.json’s version, which a release changes with it', () => {
    const pkg = JSON.parse(readFileSync(`${root}package.json`, 'utf8')) as { version: string };
    expect(VERSION).toBe(pkg.version);
  });

  it('is journaled in a new run’s runStarted, so a reader can say which version wrote it', async () => {
    const pkg = JSON.parse(readFileSync(`${root}package.json`, 'utf8')) as { version: string };
    const kit = createTestKit();
    const persistence = inMemoryPersistence({ clock: () => kit.scheduler.now() });
    const a = agent({
      name: 'triage',
      model: scriptedModel([say('Done.')]),
      system: 'S',
      persistence,
    });
    kit.system.spawn(a.run('r1', { input: 'Go.' }), 'r1');
    await kit.settle();
    const [first] = await persistence.journal.read(a.persistenceId('r1'), 1, 1);
    expect(first?.event).toMatchObject<Partial<RunEvent>>({
      type: 'runStarted',
      version: pkg.version,
    });
    await kit.shutdown();
  });
});
