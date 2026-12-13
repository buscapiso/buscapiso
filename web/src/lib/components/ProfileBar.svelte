<script lang="ts">
  import { activateProfile, ApiError, createProfile, deleteProfile, getActiveProfile, renameProfile, saveContactRole, saveProfile,
           type ProfileOverview } from '../api';
  import { fmtEur } from '../format';
  import { t } from '../i18n';
  import { bumpProfile, profileState, refreshProfiles } from '../profileState.svelte';
  import { href } from '../router.svelte';

  const profiles = $derived(profileState.list);
  const active = $derived(profiles.find((p) => p.active) ?? null);

  let overviewOpen = $state(false);
  let creating = $state(false);
  let newName = $state('');
  let copyCurrent = $state(false);
  let asClient = $state(true);
  let busy = $state(false);
  let error = $state('');

  async function select(name: string) {
    if (busy || name === active?.name) return;
    busy = true; error = '';
    try {
      await activateProfile(name);
      await refreshProfiles();
      bumpProfile();
    } catch (e) { error = e instanceof ApiError ? String(e.detail) : String(e); }
    finally { busy = false; }
  }

  async function create(e: SubmitEvent) {
    e.preventDefault();
    const name = newName.trim();
    if (!name || busy) return;
    busy = true; error = '';
    try {
      const cur = await getActiveProfile();
      if (copyCurrent) await saveProfile({ ...cur, name });
      else await createProfile({ name, city: cur.city ?? 'barcelona', listing_type: cur.listing_type });
      await activateProfile(name);
      if (asClient) await saveContactRole({ role: 'client' }).catch(() => {});
      await refreshProfiles();
      bumpProfile();
      newName = ''; creating = false; overviewOpen = false;
      location.hash = href({ name: 'settings', section: 'search' });
    } catch (err) { error = err instanceof ApiError ? String(err.detail) : String(err); }
    finally { busy = false; }
  }

  async function rename(p: ProfileOverview) {
    const to = prompt(t('profiles.renamePrompt', { name: p.name }), p.name)?.trim();
    if (!to || to === p.name || busy) return;
    busy = true; error = '';
    try {
      await renameProfile(p.name, to);
      await refreshProfiles();
      bumpProfile();
    } catch (e) { error = e instanceof ApiError ? String(e.detail) : String(e); }
    finally { busy = false; }
  }

  async function remove(p: ProfileOverview) {
    if (p.active || busy) return;
    if (!confirm(t('profiles.deleteConfirm', { name: p.name }))) return;
    busy = true; error = '';
    try {
      await deleteProfile(p.name);
      await refreshProfiles();
      bumpProfile();
    } catch (e) { error = e instanceof ApiError ? String(e.detail) : String(e); }
    finally { busy = false; }
  }
</script>

{#if profiles.length > 1}
  <div class="bar" role="region" aria-label={t('profiles.bar')}>
    <div class="inner">
      <div class="tabs" role="tablist" aria-label={t('profiles.switch')}>
        {#each profiles as p (p.name)}
          <button class="tab" class:on={p.active} role="tab" aria-selected={p.active} disabled={busy}
            onclick={() => select(p.name)}>
            <span class="name">{p.name}</span>
            {#if p.counts.liked > 0}
              <span class="badge liked" title={t('filter.liked')}>★ {p.counts.liked}</span>
            {/if}
            {#if p.counts.new > 0}
              <span class="badge" title={t('filter.new')}>{p.counts.new}</span>
            {/if}
          </button>
        {/each}
      </div>
      <div class="actions">
        <button class="mini" onclick={() => { overviewOpen = !overviewOpen; creating = false; }}
          aria-expanded={overviewOpen}>{t('profiles.overview')}</button>
        <button class="mini" onclick={() => { creating = !creating; overviewOpen = false; }}
          aria-expanded={creating}>+ {t('profiles.new')}</button>
      </div>
    </div>

    {#if error}<p class="error" role="alert">{error}</p>{/if}

    {#if creating}
      <form class="drawer" onsubmit={create}>
        <label>{t('profiles.newLabel')}
          <input type="text" maxlength="60" required bind:value={newName} placeholder={t('profiles.newPlaceholder')} />
        </label>
        <label class="check"><input type="checkbox" bind:checked={asClient} /> {t('profiles.forClient')}</label>
        <label class="check"><input type="checkbox" bind:checked={copyCurrent} /> {t('profiles.copyCurrent')}</label>
        <div class="row">
          <button class="primary" type="submit" disabled={busy || !newName.trim()}>{t('profiles.create')}</button>
          <button type="button" onclick={() => { creating = false; }}>{t('criteria.cancel')}</button>
        </div>
      </form>
    {/if}

    {#if overviewOpen}
      <div class="drawer overview">
        <table>
          <thead>
            <tr>
              <th>{t('profiles.colName')}</th>
              <th>{t('profiles.colSearch')}</th>
              <th>{t('filter.new')}</th>
              <th>{t('filter.liked')}</th>
              <th>{t('filter.progress')}</th>
              <th>{t('nav.contact')}</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            {#each profiles as p (p.name)}
              <tr class:on={p.active}>
                <td>
                  <button class="link" onclick={() => { select(p.name); overviewOpen = false; }}>
                    {p.name}{#if p.active} <span class="tag">{t('profiles.activeTag')}</span>{/if}
                  </button>
                </td>
                <td class="meta">
                  {t(`type.${p.listing_type}`)} · {fmtEur(p.budget_max)}
                  {#if p.destinations.length} · {p.destinations.join(', ')}{/if}
                </td>
                <td class="num">{p.counts.new}</td>
                <td class="num">{p.counts.liked}</td>
                <td class="num">{p.counts.progress}</td>
                <td class="num">{p.contact_pending}</td>
                <td class="ops">
                  <button class="mini" onclick={() => rename(p)}>{t('profiles.rename')}</button>
                  {#if !p.active}
                    <button class="mini" onclick={() => remove(p)}>{t('profile.delete')}</button>
                  {/if}
                </td>
              </tr>
            {/each}
          </tbody>
        </table>
      </div>
    {/if}
  </div>
{/if}

<style>
  .bar { max-width: 1440px; margin: 0 auto; border-bottom: 1px solid var(--line-strong); background: var(--surface); }
  .inner { display: flex; gap: 10px; align-items: center; justify-content: space-between; padding: 6px 20px; flex-wrap: wrap; }
  .tabs { display: flex; gap: 6px; align-items: center; flex-wrap: wrap; min-width: 0; }
  .tab { display: inline-flex; gap: 6px; align-items: center; padding: 3px 10px; min-height: 30px; font-size: 14px;
    border: 1px solid var(--line-strong); background: var(--paper); color: var(--ink); border-radius: var(--radius); }
  .tab:hover { border-color: var(--ink); }
  .tab.on { background: var(--ink); color: var(--paper); border-color: var(--ink); font-weight: 600; }
  .badge { font-size: 12px; font-variant-numeric: tabular-nums; padding: 0 5px; border-radius: 99px;
    background: var(--box); color: var(--ink); }
  .tab.on .badge { background: color-mix(in srgb, var(--paper) 20%, transparent); color: var(--paper); }
  .badge.liked { color: var(--gold-ink); }
  .tab.on .badge.liked { color: var(--gold); }
  .actions { display: flex; gap: 6px; align-items: center; }
  .mini { font-size: 13px; padding: 2px 10px; min-height: 28px; }
  .drawer { border-top: 1px solid var(--line); padding: 12px 20px; background: var(--paper); display: grid; gap: 8px; }
  .drawer label { display: grid; gap: 4px; max-width: 340px; font-size: 14px; }
  .drawer label.check { display: flex; gap: 8px; align-items: center; max-width: none; }
  .row { display: flex; gap: 8px; }
  .overview { overflow-x: auto; }
  table { width: 100%; border-collapse: collapse; font-size: 14px; }
  th, td { text-align: left; padding: 6px 8px; border-bottom: 1px solid var(--line); }
  th { font-size: 12px; text-transform: uppercase; letter-spacing: .06em; color: var(--muted); }
  tr.on { background: var(--box); }
  .num { text-align: right; font-variant-numeric: tabular-nums; }
  .meta { color: var(--muted); }
  .ops { display: flex; gap: 6px; justify-content: flex-end; }
  .link { border: 0; background: none; padding: 0; min-height: 0; font: inherit; font-weight: 600; color: var(--ink); text-decoration: underline; }
  .tag { font-size: 11px; text-transform: uppercase; letter-spacing: .05em; color: var(--gold-ink); margin-left: 4px; text-decoration: none; display: inline-block; }
  .error { margin: 0; padding: 4px 20px 8px; font-size: 13px; color: var(--bad); }
  @media (max-width: 560px) {
    .inner, .drawer { padding-inline: 14px; }
  }
</style>
