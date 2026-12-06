import { pathToFileURL } from 'node:url';

function number(value, label) {
  const result = Number(typeof value === 'string' ? value.replace(/\./g, '').replace(',', '.') : value);
  if (!Number.isSafeInteger(result) || result < 0) throw new Error('Número inválido em ' + label);
  return result;
}

export function buildSnapshot(panel, ranking, rules, syncedAt = new Date().toISOString()) {
  if (JSON.stringify(panel[0]?.slice(0, 5)) !== JSON.stringify(['nome', 'diamantes', 'posicao', 'bateu_em', 'atualizado_em'])) {
    throw new Error('Cabeçalho da aba Painel mudou');
  }
  if (ranking[0]?.[0] !== 'Posição' || ranking[0]?.[8] !== 'Horário considerado') {
    throw new Error('Cabeçalho da aba Ranking mudou');
  }
  if ([panel, ranking, rules].some(grid => grid.some(row => row.some(cell => typeof cell === 'string' && /^#(REF!|N\/A|VALUE!|ERROR!|DIV\/0!|NAME\?|NUM!|SPILL!)/.test(cell))))) {
    throw new Error('Há erro de fórmula na planilha. A versão anterior foi preservada.');
  }
  const creators = new Map();
  for (const row of panel.slice(1)) {
    if (!row[0]) continue;
    const nome = String(row[0]).trim();
    if (creators.has(nome.toLowerCase())) throw new Error('Nome repetido no Painel');
    creators.set(nome.toLowerCase(), { nome, diamantes: number(row[1], 'diamantes'), pos: null, graduadoEm: null });
  }
  const ranked = new Set();
  for (const row of ranking.slice(1)) {
    if (!row[2]) continue;
    const nome = String(row[1] || '').trim();
    const pos = number(row[0], 'posição');
    const timestamp = String(row[8] || '').trim();
    if (!nome || pos < 1 || !timestamp || timestamp.startsWith('#')) throw new Error('Ranking incompleto');
    const key = nome.toLowerCase();
    if (ranked.has(key)) throw new Error('Criador repetido no Ranking');
    ranked.add(key);
    const current = creators.get(key);
    creators.set(key, {
      nome,
      diamantes: current?.diamantes ?? number(row[3], 'diamantes ao bater'),
      pos,
      graduadoEm: timestamp,
      valor: number(row[6], 'prêmio'),
    });
  }
  const faixas = rules.slice(1, 7).map(row => ({
    de: number(row[0], 'início da faixa'),
    ate: row[1] === '' || row[1] == null ? null : number(row[1], 'fim da faixa'),
    valor: number(row[2], 'prêmio da faixa'),
  }));
  if (faixas.length !== 6 || faixas[0].de !== 1 || faixas[5].ate !== null) throw new Error('Faixas incompletas');
  for (let i = 0; i < 5; i++) {
    if (faixas[i].ate < faixas[i].de || faixas[i + 1].de !== faixas[i].ate + 1) throw new Error('Faixas inconsistentes');
  }
  const meta = number(rules.find(row => row[0] === 'Meta de diamantes')?.[1], 'meta');
  if (meta < 1) throw new Error('Meta inválida');
  return {
    creators: [...creators.values()],
    faixas,
    meta,
    sourceUpdatedAt: String(panel[1]?.[4] || ''),
    syncedAt,
  };
}

async function main() {
  const { google } = await import('googleapis');
  const auth = new google.auth.GoogleAuth({ scopes: ['https://www.googleapis.com/auth/spreadsheets.readonly'] });
  const sheets = google.sheets({ version: 'v4', auth });
  const response = await sheets.spreadsheets.values.batchGet({
    spreadsheetId: '1nfu1L4r6dFiEJLYM3A2exRE4XOnsvd8VxL-mISwDB0E',
    ranges: ["'Painel'!A1:E500", "'Ranking'!A1:I500", "'Regras'!A1:E20"],
    valueRenderOption: 'UNFORMATTED_VALUE',
    dateTimeRenderOption: 'FORMATTED_STRING',
  });
  const grids = response.data.valueRanges.map(range => range.values ?? []);
  const payload = buildSnapshot(...grids);
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SECRET_KEY;
  if (!url || !key) throw new Error('Configuração do Supabase ausente');
  const result = await fetch(url.replace(/\/$/, '') + '/rest/v1/graduacao_painel?on_conflict=id', {
    method: 'POST',
    headers: { apikey: key, Authorization: 'Bearer ' + key, 'Content-Type': 'application/json', Prefer: 'resolution=merge-duplicates,return=minimal' },
    body: JSON.stringify({ id: 'atual', payload, synced_at: payload.syncedAt }),
    signal: AbortSignal.timeout(30000),
  });
  if (!result.ok) throw new Error('Publicação respondeu ' + result.status + ': ' + await result.text());
  console.log('Graduação sincronizada: ' + payload.creators.length + ' criadores, ' + payload.creators.filter(c => c.pos).length + ' graduados.');
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(error => { console.error(error.message); process.exitCode = 1; });
}
