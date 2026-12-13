<script lang="ts">
  import type { Listing } from '../api';
  import { costLine, fmtEur, lineChips, lineColor, priceTag } from '../format';
  import { t } from '../i18n';
  import { href } from '../router.svelte';

  let { items, onclose, onremove }: {
    items: Listing[];
    onclose: () => void;
    onremove?: (id: string) => void;
  } = $props();

  const label = (l: Listing) => l.title || l.neighbourhood || l.id;

  const minCost = $derived.by(() => {
    const costs = items
      .map((l) => l.total_cost)
      .filter((c): c is number => c !== null && c !== undefined && !Number.isNaN(c));
    return costs.length ? Math.min(...costs) : null;
  });

  const destinations = $derived.by(() => {
    const seen = new Set<string>();
    const names: string[] = [];
    for (const l of items) {
      for (const name of Object.keys(l.travel ?? {})) {
        if (!seen.has(name)) {
          seen.add(name);
          names.push(name);
        }
      }
    }
    return names;
  });

  function shortestFor(dest: string): number | null {
    const mins = items
      .map((l) => l.travel?.[dest])
      .filter((m): m is number => typeof m === 'number' && !Number.isNaN(m));
    return mins.length ? Math.min(...mins) : null;
  }

  function detailsFor(l: Listing): string[] {
    const out: string[] = [];
    if (l.roommates !== null && l.roommates !== undefined) {
      out.push(`${l.roommates} ${l.roommates === 1 ? 'roommate' : 'roommates'}`);
    }
    if (l.bedrooms !== null && l.bedrooms !== undefined) {
      out.push(t(l.bedrooms === 1 ? 'listing.bedroom' : 'listing.bedrooms', { count: l.bedrooms }));
    }
    if (l.surface_m2) out.push(t('listing.surface', { m2: l.surface_m2 }));
    if (l.floor) out.push(t('listing.floor', { floor: l.floor }));
    if (l.elevator === true) out.push(t('listing.lift'));
    if (l.furnished === true) out.push(t('listing.furnished'));
    else if (l.furnished === false) out.push(t('listing.unfurnished'));
    return out;
  }

  function flagsFor(l: Listing): string[] {
    return [...(l.scam_signals ?? []), ...(l.red_flags ?? [])];
  }

  const hasDetails = $derived(items.some((l) => detailsFor(l).length > 0));
  const hasAi = $derived(items.some((l) => Boolean(l.summary || l.pros?.length || l.cons?.length)));
  const hasChecks = $derived(items.some((l) => Boolean(l.ask?.length || flagsFor(l).length)));
  const hasNotes = $derived(items.some((l) => Boolean(l.note?.trim())));
</script>

<svelte:window onkeydown={(e) => { if (e.key === 'Escape') onclose(); }} />

<div
  class="backdrop"
  role="presentation"
  onclick={(e) => { if (e.target === e.currentTarget) onclose(); }}
>
  <div class="dialog" role="dialog" aria-modal="true" aria-label={t('compare.title')}>
    <header class="head">
      <h2>{t('compare.title')}</h2>
      <button type="button" class="close" onclick={onclose}>{t('compare.close')}</button>
    </header>

    <div class="table-wrap">
      <table>
        <thead>
          <tr>
            <th scope="col" class="corner"></th>
            {#each items as l (l.id)}
              <th scope="col" class="col-head">
                <div class="col-top">
                  <span class="portal">{l.portal}</span>
                  {#if onremove}
                    <button
                      type="button"
                      class="remove"
                      aria-label={t('compare.remove')}
                      title={t('compare.remove')}
                      onclick={() => onremove(l.id)}
                    >×</button>
                  {/if}
                </div>
                {#if l.photo}
                  <img class="photo" src={l.photo} alt="" loading="lazy" />
                {/if}
                <a class="title" href={href({ name: 'listing', id: l.id })}>{label(l)}</a>
                {#if /^https?:\/\//i.test(l.url)}
                  <a class="ext" href={l.url} target="_blank" rel="noopener noreferrer">
                    {t('listing.open', { portal: l.portal })}
                  </a>
                {/if}
              </th>
            {/each}
          </tr>
        </thead>
        <tbody>
          <tr>
            <th scope="row">{t('compare.cost')}</th>
            {#each items as l (l.id)}
              {@const cheapest = minCost !== null && l.total_cost === minCost}
              <td class:cheapest>
                <div class="cost-line">
                  <strong class="price">{fmtEur(l.total_cost)}</strong>
                  <span>{t('listing.perMonth')}</span>
                </div>
                <div class="sub">{costLine(l)}</div>
                {#if priceTag(l)}<div class="tag">{priceTag(l)}</div>{/if}
              </td>
            {/each}
          </tr>

          <tr>
            <th scope="row">{t('compare.score')}</th>
            {#each items as l (l.id)}
              <td>
                <span class="score-badge">{Math.round(l.score)}</span>
              </td>
            {/each}
          </tr>

          <tr>
            <th scope="row">{t('compare.where')}</th>
            {#each items as l (l.id)}
              <td>{[l.neighbourhood, l.municipality].filter(Boolean).join(', ') || '—'}</td>
            {/each}
          </tr>

          {#each destinations as dest (dest)}
            {@const shortest = shortestFor(dest)}
            <tr>
              <th scope="row">{dest}</th>
              {#each items as l (l.id)}
                {@const min = l.travel?.[dest]}
                {@const route = l.routes?.[dest]}
                {@const isShortest = shortest !== null && min === shortest}
                <td class:shortest={isShortest}>
                  {#if typeof min === 'number' && !Number.isNaN(min)}
                    <div class="travel-min">
                      <strong>{Math.round(min)} min</strong>
                      {#each lineChips(route) as line}
                        <span class="chip" style:--chip={lineColor(line) ?? 'var(--muted)'}>{line}</span>
                      {/each}
                    </div>
                    {#if route}<div class="route">{route}</div>{/if}
                  {:else}
                    <span class="empty">—</span>
                  {/if}
                </td>
              {/each}
            </tr>
          {/each}

          {#if hasDetails}
            <tr>
              <th scope="row">{t('compare.details')}</th>
              {#each items as l (l.id)}
                {@const details = detailsFor(l)}
                <td>
                  {#if details.length}
                    <ul class="details-list">
                      {#each details as d}<li>{d}</li>{/each}
                    </ul>
                  {:else}
                    <span class="empty">—</span>
                  {/if}
                </td>
              {/each}
            </tr>
          {/if}

          {#if hasAi}
            <tr>
              <th scope="row">{t('compare.ai')}</th>
              {#each items as l (l.id)}
                <td>
                  {#if l.summary || l.pros?.length || l.cons?.length}
                    {#if l.summary}<p class="ai-summary">{l.summary}</p>{/if}
                    {#if l.pros?.length}
                      <div class="pros">
                        <strong>{t('listing.pros')}</strong>
                        <ul>{#each l.pros as p}<li>{p}</li>{/each}</ul>
                      </div>
                    {/if}
                    {#if l.cons?.length}
                      <div class="cons">
                        <strong>{t('listing.cons')}</strong>
                        <ul>{#each l.cons as c}<li>{c}</li>{/each}</ul>
                      </div>
                    {/if}
                  {:else}
                    <span class="empty">—</span>
                  {/if}
                </td>
              {/each}
            </tr>
          {/if}

          {#if hasChecks}
            <tr>
              <th scope="row">{t('compare.check')}</th>
              {#each items as l (l.id)}
                {@const flags = flagsFor(l)}
                <td>
                  {#if l.ask?.length || flags.length}
                    {#if l.ask?.length}
                      <p class="askfirst">{t('listing.askFirst', { what: l.ask.join(', ') })}</p>
                    {/if}
                    {#if flags.length}
                      <div class="flags">
                        <strong>{t('listing.redFlags')}</strong>
                        <ul>{#each flags as f}<li>{f}</li>{/each}</ul>
                      </div>
                    {/if}
                  {:else}
                    <span class="empty">—</span>
                  {/if}
                </td>
              {/each}
            </tr>
          {/if}

          <tr>
            <th scope="row">{t('compare.status')}</th>
            {#each items as l (l.id)}
              <td><span class="status">{t(`status.${l.status}`)}</span></td>
            {/each}
          </tr>

          {#if hasNotes}
            <tr>
              <th scope="row">{t('compare.note')}</th>
              {#each items as l (l.id)}
                <td>
                  {#if l.note?.trim()}
                    <p class="note">{l.note}</p>
                  {:else}
                    <span class="empty">—</span>
                  {/if}
                </td>
              {/each}
            </tr>
          {/if}
        </tbody>
      </table>
    </div>
  </div>
</div>

<style>
  .backdrop {
    position: fixed;
    inset: 0;
    z-index: 60;
    background: rgb(31 44 69 / 0.45);
    display: grid;
    place-items: center;
    padding: 20px;
  }

  .dialog {
    width: min(1080px, 100%);
    max-height: calc(100vh - 40px);
    display: flex;
    flex-direction: column;
    background: var(--paper);
    color: var(--ink);
    border: 1.5px solid var(--ink);
    border-radius: var(--radius);
    box-shadow: 0 14px 40px rgb(31 44 69 / 0.25);
    font-family: var(--text);
    overflow: hidden;
  }

  .head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    padding: 12px 16px;
    background: var(--surface);
    border-bottom: 3px double var(--ink);
  }

  .head h2 {
    margin: 0;
    font-family: var(--serif);
    font-size: 22px;
  }

  .table-wrap {
    overflow: auto;
    flex: 1;
    background: var(--paper);
  }

  table {
    width: 100%;
    border-collapse: collapse;
    font-size: 14.5px;
  }

  th,
  td {
    border-bottom: 1px solid var(--line);
    border-right: 1px solid var(--line);
    padding: 10px 12px;
    vertical-align: top;
    text-align: left;
  }

  tr > :last-child {
    border-right: none;
  }

  thead th {
    background: var(--surface);
    border-bottom: 1.5px solid var(--ink);
  }

  .corner {
    width: 132px;
    min-width: 112px;
  }

  .col-head {
    min-width: 210px;
    font-weight: 400;
  }

  .col-top {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    margin-bottom: 6px;
  }

  .portal {
    font-size: 11.5px;
    letter-spacing: 0.06em;
    text-transform: uppercase;
    color: var(--muted);
  }

  .remove {
    min-height: 26px;
    padding: 0 8px;
    font-size: 16px;
    line-height: 1;
    color: var(--muted);
    border-color: var(--line-strong);
  }

  .remove:hover {
    color: var(--bad);
    border-color: var(--bad);
  }

  .photo {
    width: 100%;
    aspect-ratio: 16 / 10;
    object-fit: cover;
    display: block;
    margin-bottom: 8px;
    background: var(--box);
    filter: saturate(0.85);
  }

  .title {
    display: block;
    font-family: var(--serif);
    font-size: 17px;
    font-weight: 650;
    line-height: 1.25;
    color: var(--ink);
    text-decoration: none;
    margin-bottom: 4px;
  }

  .title:hover {
    text-decoration: underline;
    text-decoration-thickness: 1px;
  }

  .ext {
    font-size: 13px;
  }

  tbody th[scope='row'] {
    position: sticky;
    left: 0;
    background: var(--box);
    font-family: var(--display);
    font-stretch: 80%;
    font-weight: 700;
    font-size: 13px;
    letter-spacing: 0.03em;
    text-transform: uppercase;
    color: var(--muted);
    z-index: 1;
  }

  .cheapest {
    background: color-mix(in srgb, var(--ok) 9%, transparent);
  }

  .cost-line {
    display: flex;
    align-items: baseline;
    gap: 4px;
    font-family: var(--serif);
    font-style: italic;
    color: var(--muted);
  }

  .price {
    font-family: var(--display);
    font-style: normal;
    font-stretch: 75%;
    font-weight: 800;
    font-size: 26px;
    line-height: 1;
    color: var(--ink);
    font-variant-numeric: tabular-nums;
  }

  .cheapest .price {
    color: var(--ok);
  }

  .sub {
    font-size: 13px;
    color: var(--muted);
    margin-top: 2px;
  }

  .tag {
    font-size: 12.5px;
    color: var(--ok);
    font-weight: 600;
    margin-top: 3px;
  }

  .score-badge {
    display: inline-grid;
    place-items: center;
    width: 44px;
    height: 44px;
    border-radius: 50%;
    border: 2px solid var(--gold);
    color: var(--gold-ink);
    font-family: var(--display);
    font-stretch: 75%;
    font-weight: 800;
    font-size: 19px;
    font-variant-numeric: tabular-nums;
  }

  .shortest {
    background: color-mix(in srgb, var(--ok) 9%, transparent);
  }

  .travel-min {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 4px 6px;
  }

  .shortest .travel-min strong {
    color: var(--ok);
  }

  .chip {
    background: var(--chip);
    color: #fff;
    font-size: 11px;
    font-weight: 700;
    padding: 1px 5px;
    border-radius: 2px;
    line-height: 1.4;
  }

  .route {
    font-size: 13px;
    color: var(--muted);
    margin-top: 2px;
  }

  .details-list,
  .pros ul,
  .cons ul,
  .flags ul {
    margin: 2px 0 0;
    padding-left: 16px;
    font-size: 13.5px;
  }

  .details-list {
    margin: 0;
  }

  .ai-summary {
    margin: 0 0 6px;
    font-family: var(--serif);
    font-size: 14.5px;
    line-height: 1.4;
  }

  .pros,
  .cons {
    margin-top: 4px;
  }

  .pros strong {
    color: var(--ok);
    font-size: 13px;
  }

  .cons strong {
    color: var(--bad);
    font-size: 13px;
  }

  .askfirst {
    margin: 0 0 6px;
    font-size: 13px;
    font-weight: 700;
    color: var(--gold-ink);
    border: 1px solid var(--gold);
    padding: 2px 7px;
    background: color-mix(in srgb, var(--gold) 10%, transparent);
  }

  .flags strong,
  .flags ul {
    color: var(--bad);
  }

  .flags strong {
    font-size: 13px;
  }

  .status {
    display: inline-block;
    border: 1px solid var(--line-strong);
    border-radius: var(--radius);
    padding: 1px 8px;
    font-size: 12.5px;
    letter-spacing: 0.04em;
    text-transform: uppercase;
    background: var(--surface);
  }

  .note {
    margin: 0;
    font-family: var(--serif);
    font-size: 14.5px;
    white-space: pre-line;
  }

  .empty {
    color: var(--muted);
  }

  @media (max-width: 600px) {
    .backdrop {
      padding: 8px;
    }
    .dialog {
      max-height: calc(100vh - 16px);
    }
  }
</style>
