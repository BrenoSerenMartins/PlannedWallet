// Exact billing names only. A payment processor alone cannot identify the seller.
const brands = new Map<string, [string, ...string[]]>([
  ['ifood com agencia de restaurantes online s a', ['ifood', 'Delivery', 'Alimentação']],
  ['uber do brasil tecnologia ltda', ['uber', 'Transporte', 'Mobilidade']],
  ['google brasil pagamentos ltda', ['google']],
  ['amazon servicos de varejo do brasil ltda', ['amazon']],
  ['netflix entretenimento brasil ltda', ['netflix', 'Streaming', 'Assinaturas']],
]);
export function merchantHints(party: string) {
  const brand = brands.get(party);
  if (brand) return { brand: brand[0], categories: [...brand] };
  if (/\bsupermercados?\b|^mercado (?!pago\b|livre\b)| mercado$/.test(party))
    return { categories: ['Mercado', 'Supermercado', 'Supermercados'] };
  if (/^(?:posto de combustiveis|rede \w+ de postos)\b|\bcomercio de combustiveis\b/.test(party))
    return { categories: ['Combustível', 'Combustíveis'] };
  if (/\b(?:farmacia|drogaria)s?\b/.test(party)) return { categories: ['Farmácia', 'Saúde'] };
  if (/\b(?:restaurante|pizzaria|lanchonete|padaria)s?\b/.test(party))
    return { categories: ['Restaurantes', 'Alimentação'] };
  return undefined;
}
