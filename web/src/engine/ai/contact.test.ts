import { describe, expect, it } from 'vitest';
import type { ZodType, ZodTypeDef } from 'zod';
import { emptyListing } from '../model';
import { chatPrompt, draftMany, draftOne, fillTemplate, questionsFor, readChatReply, type ContactCase } from './contact';
import { AIError, type AIProvider } from './providers';

function room(id: string, over: Partial<ContactCase> = {}): ContactCase {
  return {
    id,
    listing: { ...emptyListing('idealista', id, `https://x/${id}`), title: `Habitación ${id}`, price: 450, expenses: 40,
      neighbourhood: 'Gràcia', municipality: 'Barcelona', description: 'Piso tranquilo, dos compañeras.' },
    facts: [{ label: 'Pets', value: 'not allowed' }],
    ask: ['registration (empadronamiento)', 'bathroom'],
    travel: { Work: 18.4 },
    ...over,
  };
}

/** Un proveedor que contesta lo que le digamos y apunta lo que le piden. */
function fake(json: (user: string, call: number) => unknown, text = 'Hola'): AIProvider & { users: string[]; systems: string[] } {
  const users: string[] = [], systems: string[] = [];
  return { name: 'fake', model: 'm', usage: { calls: 0, inputTokens: 0, outputTokens: 0 }, users, systems,
    text: async (s: string, u: string) => { systems.push(s); users.push(u); return text; },
    async json<T>(s: string, u: string, schema: ZodType<T, ZodTypeDef, unknown>): Promise<T> {
      systems.push(s); users.push(u);
      return schema.parse(await json(u, users.length - 1));
    } };
}
const idsIn = (user: string) => [...user.matchAll(/<listing id="(\d+)">/g)].map((m) => m[1]);

describe('one message', () => {
  it('tells the model what is known, what to ask and how far the places are', async () => {
    const p = fake(() => ({}), '"Hola, soy Ana."');
    expect(await draftOne(p, room('a'), 'Ana, enfermera', 'Hola, soy Ana.')).toBe('Hola, soy Ana.');
    const u = p.users[0];
    expect(u).toContain('<me>\nAna, enfermera\n</me>');
    expect(u).toContain('<template>\nHola, soy Ana.\n</template>');
    expect(u).toContain('Already stated, do not ask: Pets: not allowed');
    expect(u).toContain('Ask about: registration (empadronamiento), bathroom');
    expect(u).toContain('Travel: 18 min to Work');
    expect(u).toContain('bills: 40 EUR/month');
    expect(p.systems[0]).toMatch(/language of the listing/);
  });
  it('leaves the template out when there is none, and asks at most three things', async () => {
    const p = fake(() => ({}));
    await draftOne(p, room('a', { ask: ['pets', 'smoking', 'couples', 'bathroom'] }), '');
    expect(p.users[0]).not.toContain('<template>');
    expect(p.users[0]).toContain('Ask about: pets, smoking, couples\n');
    expect(p.users[0]).toContain('(nothing given)');
  });
  it('writes in third person with agent and client tags in client mode', async () => {
    const p = fake(() => ({}), 'Hola, busco habitación para un estudiante.');
    await draftOne(p, room('a'), 'Estudiante de máster', '', { role: 'client', agentIntro: 'Laura, agencia' });
    expect(p.systems[0]).toMatch(/third person/i);
    expect(p.users[0]).toContain('<agent>\nLaura, agencia\n</agent>');
    expect(p.users[0]).toContain('<client>\nEstudiante de máster\n</client>');
    expect(p.users[0]).not.toContain('<me>');
  });
});

describe('many messages', () => {
  it('writes in batches of eight and maps each answer back to its listing', async () => {
    const cases = Array.from({ length: 10 }, (_, i) => room(`r${i}`));
    const p = fake((u) => ({ messages: idsIn(u).map((id) => ({ id, message: `msg ${id}` })) }));
    const r = await draftMany(p, cases, 'Ana');
    expect(p.users.map(idsIn).map((x) => x.length)).toEqual([8, 2]);
    expect(r.texts.get('r0')).toBe('msg 0');
    expect(r.texts.get('r9')).toBe('msg 1');
    expect(r.texts.size).toBe(10);
    expect(r.stopped).toBeNull();
  });
  it('asks again for the ones missing from an answer', async () => {
    const p = fake((u, call) => ({ messages: idsIn(u).filter((id) => call > 0 || id !== '1').map((id) => ({ id, message: `m${call}` })) }));
    const r = await draftMany(p, [room('a'), room('b'), room('c')], '');
    expect(p.users).toHaveLength(2);
    expect(idsIn(p.users[1])).toEqual(['0']);
    expect(r.texts.get('b')).toBe('m1');
    expect(r.texts.size).toBe(3);
  });
  it('waits on a per-minute limit and stops on a daily one', async () => {
    const waits: number[] = [];
    let n = 0;
    const p = fake((u) => {
      if (n++ === 0) { const e = new AIError('slow down', 429); e.retryAfterMs = 2000; throw e; }
      return { messages: idsIn(u).map((id) => ({ id, message: 'ok' })) };
    });
    expect((await draftMany(p, [room('a')], '', '', { sleep: async (ms) => { waits.push(ms); } })).texts.size).toBe(1);
    expect(waits).toEqual([2000]);

    const daily = fake(() => { const e = new AIError('quota', 429); e.daily = true; throw e; });
    const r = await draftMany(daily, Array.from({ length: 10 }, (_, i) => room(`r${i}`)), '', '', { sleep: async () => {} });
    expect(daily.users).toHaveLength(1);
    expect(r.stopped?.message).toBe('quota');
    expect(r.texts.size).toBe(0);
  });
  it('skips a batch that fails and goes on with the next', async () => {
    let n = 0;
    const p = fake((u) => {
      if (n++ === 0) throw new AIError('bad gateway', 502);
      return { messages: idsIn(u).map((id) => ({ id, message: 'ok' })) };
    });
    const r = await draftMany(p, Array.from({ length: 9 }, (_, i) => room(`r${i}`)), '');
    expect(r.texts.size).toBe(1);
    expect(r.failures.map((e) => e.message)).toEqual(['bad gateway']);
    expect(r.stopped).toBeNull();
  });
});

describe('a chat without an API', () => {
  it('numbers the listings from 1 and asks for JSON', () => {
    const prompt = chatPrompt([room('a'), room('b')], 'Ana', 'Hola {questions}');
    expect(idsIn(prompt)).toEqual(['1', '2']);
    expect(prompt).toContain('{"messages": [{"id": "1", "message": "..."}]}');
    expect(prompt).toContain('<template>\nHola {questions}\n</template>');
  });
  it('reads the reply in a code block, loose, or as a bare list', () => {
    const block = 'Aquí tienes:\n```json\n{"messages": [{"id": "1", "message": "Hola A"}, {"id": 2, "message": " Hola B "}]}\n```';
    expect([...readChatReply(block)]).toEqual([['1', 'Hola A'], ['2', 'Hola B']]);
    expect(readChatReply('[{"id": "1", "message": "Hi"}]').get('1')).toBe('Hi');
  });
  it('says so when the reply has no messages', () => {
    expect(() => readChatReply('Claro, aquí van los mensajes: ...')).toThrow(/no messages/);
    expect(() => readChatReply('{"messages": []}')).toThrow(/no messages/);
  });
});

describe('the template without AI', () => {
  it('fills the gaps and asks in the language given', () => {
    const t = 'Hola, me interesa {title} en {neighbourhood} por {price} €. {questions}\nGracias.';
    expect(fillTemplate(t, room('a'), 'es'))
      .toBe('Hola, me interesa Habitación a en Gràcia por 450 €. ¿Podría empadronarme? ¿El baño es privado o compartido?\nGracias.');
    expect(fillTemplate('{questions}', room('a'), 'ca')).toBe("M'hi podria empadronar? El bany és privat o compartit?");
  });
  it('leaves no double spaces or empty lines where nothing was asked', () => {
    expect(fillTemplate('Hola.  {questions}\n\n\n\nGracias.', room('a', { ask: [] }), 'es')).toBe('Hola.\n\nGracias.');
  });
  it('knows a question for everything the ranking can ask about', () => {
    const asked = ['who lives there', 'pets', 'smoking', 'registration (empadronamiento)', 'agency fee', 'exterior or interior',
      'couples', 'bathroom', 'bed size', 'who the roommates are', 'lift', 'furnishing', 'air conditioning', 'heating',
      'balcony or terrace', 'washing machine', 'dishwasher', 'wifi included', 'cleaning included'];
    for (const a of asked) for (const lang of ['en', 'es', 'ca'] as const) expect(questionsFor([a], lang), `${a} ${lang}`).toHaveLength(1);
    expect(questionsFor(['something new'], 'es')).toEqual([]);
  });
});
