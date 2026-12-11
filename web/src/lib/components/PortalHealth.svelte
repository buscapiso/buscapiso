<script lang="ts">
  import { portalHealth, type PortalHealthRow } from '../api';
  import { locale, t } from '../i18n';

  let rows = $state<PortalHealthRow[]>([]);
  let loaded = $state(false);
  const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString(locale() === 'en' ? 'en-GB' : locale(),
    { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : t('health.never'));

  $effect(() => {
    portalHealth().then((r) => { rows = Array.isArray(r) ? r : []; }).catch(() => {}).finally(() => { loaded = true; });
  });
</script>

<section>
  <h2>{t('health.title')}</h2>
  <p class="help">{t('health.help')}</p>
  {#if loaded && !rows.length}
    <p class="help">{t('health.none')}</p>
  {:else if rows.length}
    <table>
      <thead>
        <tr><th scope="col">{t('health.portal')}</th><th scope="col">{t('health.lastOk')}</th>
          <th scope="col">{t('health.listings')}</th><th scope="col">{t('health.error')}</th></tr>
      </thead>
      <tbody>
        {#each rows as r (r.portal)}
          <tr class:bad={!!r.error}>
            <th scope="row">{r.label}</th><td>{when(r.lastOk)}</td><td>{r.listings}</td>
            <td>{r.error ?? t('health.ok')}</td>
          </tr>
        {/each}
      </tbody>
    </table>
  {/if}
</section>

<style>
  section { margin-bottom: 24px; }
  h2 { font-size: 17px; margin: 0 0 8px; }
  .help { font-size: 13px; color: var(--muted); margin: 4px 0; }
  table { border-collapse: collapse; width: 100%; font-size: 14px; }
  th, td { text-align: left; padding: 4px 10px 4px 0; border-bottom: 1px solid var(--line); vertical-align: top; }
  thead th { font-size: 12px; text-transform: uppercase; letter-spacing: .06em; color: var(--muted); }
  tbody th { font-weight: 600; }
  tr.bad td:last-child { color: var(--bad); }
</style>
