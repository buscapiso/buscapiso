<script lang="ts">
  import { ApiError, clearContactSent, contactPrompt, editContact, getContact, markContactSent, pasteContactReply,
           removeFromContact, saveContactAbout, saveContactRole, saveContactTemplate, writeContact, type ContactItem,
           type ContactState, type ContactWritten } from '../lib/api';
  import { href } from '../lib/router.svelte';
  import { fmtEur, intlLocale } from '../lib/format';
  import { locale, t } from '../lib/i18n';
  import { FOLLOW_UP_DAYS, noReply, visitsIcs } from '../lib/followup';
  import { profileState, refreshProfiles } from '../lib/profileState.svelte';

  let st = $state<ContactState | null>(null);
  let template = $state('');
  let about = $state('');
  let role = $state<'self' | 'client'>('self');
  let agentIntro = $state('');
  /** La IA escribe sola lo que falte al abrir la pagina, una vez por perfil. */
  let autoTried = false;
  let busy = $state('');
  let note = $state('');
  let error = $state('');
  let reply = $state('');
  let copied = $state<string | null>(null);

  const pending = $derived((st?.items ?? []).filter((x) => !x.sent_at));
  const sent = $derived((st?.items ?? []).filter((x) => x.sent_at));
  const empty = $derived(pending.filter((x) => !x.text.trim()).length);
  // Si todos tienen ya mensaje, los botones vuelven a escribirlos todos (tras cambiar la plantilla, por ejemplo).
  const target = $derived(empty ? {} : { ids: pending.map((x) => x.id) });
  const howMany = $derived(empty || pending.length);

  const why = (e: unknown) => (e instanceof ApiError ? String(e.detail) : String(e));
  const knowsYou = $derived(!!(about.trim() || st?.profile_description.trim()));

  async function load() {
    autoTried = false;
    try {
      st = await getContact();
      template = st.template;
      about = st.about;
      role = st.role ?? 'self';
      agentIntro = st.agent_intro ?? '';
    } catch (e) { error = why(e); return; }
    await autoWrite();
  }
  async function autoWrite() {
    if (autoTried || !st?.has_ai || !knowsYou || !pending.some((x) => !x.text.trim())) return;
    autoTried = true;
    await act('ai', () => writeContact('ai'));
  }
  $effect(() => { void profileState.revision; load(); });

  /** Corre una accion de la pagina: una a la vez, y su error a la vista. */
  async function act(what: string, f: () => Promise<ContactState | ContactWritten>) {
    busy = what; error = ''; note = '';
    try {
      const r = await f();
      st = r;
      if ('written' in r) {
        note = t('contact.written', { count: r.written });
        if (r.missing) note += ' ' + t('contact.missing', { count: r.missing, error: r.error || t('contact.noAnswer') });
      }
    } catch (e) { error = why(e); } finally { busy = ''; }
  }

  // Se guarda al salir de la caja, sin bloquear los botones: el clic que la
  // hace perder el foco (en "Rellenar", por ejemplo) tiene que llegar.
  async function saveTemplate() {
    if (!st || template === st.template) return;
    try { st = await saveContactTemplate(template); } catch (e) { error = why(e); }
  }
  async function saveAbout() {
    if (!st || about === st.about) return;
    try { st = await saveContactAbout(about); } catch (e) { error = why(e); return; }
    await autoWrite();
  }
  async function changeRole(next: 'self' | 'client') {
    role = next;
    try { st = await saveContactRole({ role: next }); refreshProfiles(); } catch (e) { error = why(e); }
  }
  async function saveAgentIntro() {
    if (!st || agentIntro === (st.agent_intro ?? '')) return;
    try { st = await saveContactRole({ agent_intro: agentIntro }); } catch (e) { error = why(e); }
  }
  /** Lo que hay escrito ahora en su caja, aunque aun no se haya guardado. */
  const current = (x: ContactItem) => (document.getElementById(`msg-${x.id}`) as HTMLTextAreaElement | null)?.value ?? x.text;
  // Guardar al salir de la caja no bloquea los botones: "Enviado" justo despues debe valer.
  async function saveText(x: ContactItem, text: string) {
    if (text === x.text) return;
    try { st = await editContact(x.id, text); } catch (e) { error = why(e); }
  }
  async function copy(x: ContactItem) {
    try {
      await navigator.clipboard.writeText(current(x));
      copied = x.id;
      setTimeout(() => { if (copied === x.id) copied = null; }, 2500);
    } catch { error = t('contact.copyFailed'); }
  }
  async function copyPrompt() {
    busy = 'prompt'; error = ''; note = '';
    try {
      const p = await contactPrompt();
      await navigator.clipboard.writeText(p.prompt);
      note = t('contact.promptCopied', { count: p.count });
    } catch (e) { error = why(e); } finally { busy = ''; }
  }
  async function readReply() {
    await act('paste', () => pasteContactReply(reply));
    if (!error) reply = '';
  }
  const dayOf = (iso: string) => new Date(iso).toLocaleDateString(intlLocale(), { day: 'numeric', month: 'short' });
  const followUp = (x: ContactItem) => t('contact.followUpText', { date: dayOf(x.sent_at!), title: x.listing.title });
  async function copyFollowUp(x: ContactItem) {
    try {
      await navigator.clipboard.writeText(followUp(x));
      copied = x.id;
      setTimeout(() => { if (copied === x.id) copied = null; }, 2500);
    } catch { error = t('contact.copyFailed'); }
  }
  /** Fecha elegida para cada visita, por anuncio (datetime-local). */
  let visitAt = $state<Record<string, string>>({});
  function downloadVisit(v: NonNullable<ContactState['visits']>[number]) {
    const start = new Date(visitAt[v.id]);
    if (Number.isNaN(start.getTime())) return;
    const ics = visitsIcs([{ ...v, start }], (title) => t('contact.visitEvent', { title }), new Date());
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([ics], { type: 'text/calendar' }));
    a.download = `visit-${v.id}.ics`;
    a.click();
    URL.revokeObjectURL(a.href);
  }
  const date = (iso: string) => new Date(iso).toLocaleDateString(intlLocale(),
    { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
</script>

<h1>{t('contact.title')}{#if st?.profile_name && profileState.list.length > 1} <span class="who">· {st.profile_name}</span>{/if}</h1>
<p class="intro">{t('contact.intro')}</p>

{#if error}<p class="error" role="alert">{error}</p>{/if}

{#if st}
  {#if profileState.list.length > 1 || role === 'client'}
    <fieldset class="role">
      <legend>{t('contact.roleLegend')}</legend>
      <label class="choice"><input type="radio" name="contact-role" value="self" checked={role === 'self'} onchange={() => changeRole('self')} />
        {t('contact.roleSelf')}</label>
      <label class="choice"><input type="radio" name="contact-role" value="client" checked={role === 'client'} onchange={() => changeRole('client')} />
        {t('contact.roleClient')}</label>
    </fieldset>
  {:else}
    <p class="role-hint"><button class="link" onclick={() => changeRole('client')}>{t('contact.switchToClient')}</button></p>
  {/if}

  {#if role === 'client'}
    <section class="field">
      <label for="agent-intro">{t('contact.agentIntro')}</label>
      <textarea id="agent-intro" rows="2" bind:value={agentIntro} onblur={saveAgentIntro}
        placeholder={t('contact.agentIntroPlaceholder')}></textarea>
      <p class="help">{t('contact.agentIntroHelp')}</p>
    </section>
  {/if}

  <section class="field">
    <label for="about">{t(role === 'client' ? 'contact.aboutClient' : 'contact.about')}</label>
    <textarea id="about" rows="3" bind:value={about} onblur={saveAbout}
      placeholder={st.profile_description || t('contact.eg', { text: t('contact.aboutPlaceholder') })}></textarea>
    <p class="help">{t(st.has_ai ? 'contact.aboutHelp' : 'contact.aboutHelpChat')}
      {#if !about.trim() && st.profile_description}{t('contact.aboutFallback')}{/if}</p>
  </section>

  <details class="field" open={!st.has_ai || !!st.template}>
    <summary>{t(st.has_ai ? 'contact.templateOptional' : 'contact.template')}</summary>
    <textarea id="template" aria-label={t('contact.template')} rows="5" bind:value={template} onblur={saveTemplate}
      placeholder={t('contact.eg', { text: t('contact.templatePlaceholder') })}></textarea>
    <p class="help">{t('contact.templateHelp')}</p>
  </details>

  {#if st.items.length === 0}
    <p class="empty">{t('contact.empty')}</p>
  {:else}
    <section class="tools" aria-label={t('contact.write')}>
      <div class="row">
        {#if st.has_ai}
          <button class="primary" disabled={!!busy || !howMany} onclick={() => act('ai', () => writeContact('ai', target))}>
            {busy === 'ai' ? t('contact.writing') : t('contact.writeAI', { count: howMany })}</button>
        {/if}
        {#if !st.has_ai || template.trim()}
          <button disabled={!!busy || !howMany || !template.trim()}
            onclick={async () => { await saveTemplate(); await act('fill', () => writeContact('template', { ...target, lang: locale() })); }}>
            {t('contact.writeTemplate', { count: howMany })}</button>
        {/if}
        <span class="progress">{t('contact.progress', { sent: sent.length, total: st.items.length })}</span>
      </div>
      {#if st.has_ai && !knowsYou}
        <p class="help">{t('contact.needAbout')}</p>
      {/if}
      {#if !st.has_ai}
        <p class="help">{t('contact.noAI')} <a href={href({ name: 'settings', section: 'ai' })}>{t('contact.setUpAI')}</a></p>
      {/if}
      <details class="chat">
        <summary>{t('contact.chat')}</summary>
        <p class="help">{t('contact.chatHelp')}</p>
        <ol>
          <li><button disabled={!!busy || !pending.length} onclick={copyPrompt}>{t('contact.copyPrompt')}</button></li>
          <li>{t('contact.pasteInChat')}</li>
          <li><label>{t('contact.reply')}<textarea rows="4" bind:value={reply}></textarea></label>
            <button disabled={!!busy || !reply.trim()} onclick={readReply}>{t('contact.readReply')}</button></li>
        </ol>
      </details>
      {#if note}<p class="note" role="status">{note}</p>{/if}
    </section>

    <ol class="items">
      {#each pending as x (x.id)}
        <li class="item">
          <header>
            <a class="title" href={href({ name: 'listing', id: x.id })}>{x.listing.title}</a>
            <span class="meta">{x.listing.portal} · {fmtEur(x.listing.total_cost)} · {x.listing.neighbourhood}</span>
          </header>
          {#if x.listing.ask.length}<p class="ask">{t('contact.ask', { what: x.listing.ask.join(', ') })}</p>{/if}
          <label class="sr" for="msg-{x.id}">{t('contact.message', { title: x.listing.title })}</label>
          <textarea id="msg-{x.id}" rows="6" value={x.text} placeholder={t('contact.noMessage')}
            onblur={(e) => saveText(x, (e.currentTarget as HTMLTextAreaElement).value)}></textarea>
          <div class="row">
            {#if x.listing.url}
              <a class="button primary" class:off={!x.text.trim()} href={x.listing.url} target="_blank" rel="noopener noreferrer"
                onclick={() => copy(x)}>{t('contact.copyOpen', { portal: x.listing.portal })}</a>
            {:else}
              <button disabled={!x.text.trim()} onclick={() => copy(x)}>{t('contact.copy')}</button>
            {/if}
            <button disabled={!!busy} onclick={() => act('sent', () => markContactSent(x.id, current(x)))}>{t('contact.markSent')}</button>
            {#if st.has_ai}
              <button disabled={!!busy} onclick={() => act('ai', () => writeContact('ai', { ids: [x.id] }))}>{t('contact.rewrite')}</button>
            {/if}
            <button class="quiet" disabled={!!busy} onclick={() => act('remove', () => removeFromContact(x.id))}>{t('contact.remove')}</button>
            {#if copied === x.id}<span class="copied" role="status">{t('contact.copied')}</span>{/if}
          </div>
        </li>
      {/each}
    </ol>

    {#if sent.length}
      <section class="sent">
        <h2>{t('contact.sentTitle', { count: sent.length })}</h2>
        <ul>
          {#each sent as x (x.id)}
            <li><a href={href({ name: 'listing', id: x.id })}>{x.listing.title}</a>
              <span class="meta">{t('contact.sentOn', { date: date(x.sent_at!) })} · {t(`status.${x.listing.status}`)}</span>
              {#if noReply(x.sent_at, x.listing.status, new Date())}
                <span class="noreply">{t('contact.noReply', { days: FOLLOW_UP_DAYS })}</span>
                <button onclick={() => copyFollowUp(x)}>{t('contact.followUp')}</button>
                {#if copied === x.id}<span class="copied" role="status">{t('contact.copied')}</span>{/if}
                <p class="followup">{followUp(x)}</p>
              {/if}</li>
          {/each}
        </ul>
        <button disabled={!!busy} onclick={() => act('clear', () => clearContactSent())}>{t('contact.clearSent')}</button>
      </section>
    {/if}
  {/if}
  {#if st.visits?.length}
    <section class="visits">
      <h2>{t('contact.visitsTitle')}</h2>
      <p class="help">{t('contact.visitsHelp')}</p>
      <ul>
        {#each st.visits as v (v.id)}
          <li>
            <a href={href({ name: 'listing', id: v.id })}>{v.title}</a>
            <input type="datetime-local" aria-label={t('contact.visitWhen', { title: v.title })} bind:value={visitAt[v.id]} />
            <button disabled={!visitAt[v.id]} onclick={() => downloadVisit(v)}>{t('contact.visitDownload')}</button>
          </li>
        {/each}
      </ul>
    </section>
  {/if}
{:else if !error}
  <p class="muted">…</p>
{/if}

<style>
  h1 { margin: 6px 0 4px; }
  .who { font-weight: 400; color: var(--muted); font-size: .75em; }
  .role { border: 1px solid var(--line); border-radius: var(--radius); background: var(--surface);
    padding: 8px 12px; margin: 0 0 14px; display: flex; flex-wrap: wrap; gap: 6px 18px; align-items: center; }
  .role legend { font-weight: 700; font-size: 13px; padding: 0 4px; }
  .choice { display: flex; gap: 6px; align-items: center; font-size: 14px; }
  .role-hint { margin: -8px 0 12px; font-size: 13px; }
  .role-hint .link { border: 0; background: none; padding: 0; min-height: 0; color: var(--muted); text-decoration: underline; font: inherit; }
  .intro { margin: 0 0 16px; font-family: var(--serif); font-size: 17px; max-width: 70ch; }
  .field { display: grid; gap: 6px; margin-bottom: 14px; }
  .field label, .field summary { font-weight: 700; }
  .field summary { cursor: pointer; }
  details.field[open] summary { margin-bottom: 6px; }
  textarea { width: 100%; }
  .help { margin: 0; font-size: 13px; color: var(--muted); max-width: 75ch; }
  .tools { border-top: 3px double var(--ink); border-bottom: 1px solid var(--line); padding: 10px 0; display: grid; gap: 8px;
    margin-bottom: 8px; }
  .row { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
  .progress { margin-left: auto; font-size: 14px; color: var(--muted); }
  .chat summary { cursor: pointer; font-size: 14px; }
  .chat ol { display: grid; gap: 8px; padding-left: 22px; margin: 8px 0 0; }
  .chat label { display: grid; gap: 4px; font-size: 14px; margin-bottom: 6px; }
  .note { margin: 0; font-size: 14px; }
  .items { list-style: none; padding: 0; margin: 0; display: grid; }
  .item { display: grid; gap: 6px; padding: 14px 0; border-bottom: 1px solid var(--line); }
  .item header { display: flex; gap: 10px; align-items: baseline; flex-wrap: wrap; }
  .title { font-family: var(--serif); font-size: 19px; font-weight: 600; color: var(--ink); }
  .meta { font-size: 13px; color: var(--muted); }
  .ask { margin: 0; font-size: 13px; color: var(--gold-ink); }
  a.off { opacity: .5; pointer-events: none; }
  .quiet { border-color: transparent; color: var(--muted); }
  .copied { font-size: 13px; color: var(--good, var(--ink)); }
  .sent { margin-top: 20px; }
  .sent h2 { font-size: 18px; margin: 0 0 6px; }
  .sent ul { margin: 0 0 10px; padding-left: 18px; }
  .noreply { margin-left: 8px; font-size: 13px; color: var(--bad); font-weight: 700; }
  .followup { margin: 4px 0 8px; font-size: 14px; max-width: 70ch; }
  .visits { margin-top: 20px; }
  .visits h2 { font-size: 18px; margin: 0 0 6px; }
  .visits ul { list-style: none; padding: 0; display: grid; gap: 8px; }
  .visits li { display: flex; gap: 10px; align-items: center; flex-wrap: wrap; }
  .empty { font-family: var(--serif); font-style: italic; color: var(--muted); font-size: 18px; }
  .error { color: var(--bad); }
  .muted { color: var(--muted); }
  .sr { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); }
</style>
