// Drinks menu of Gourmet d'Asie, transcribed from the printed menu photographed
// on 2026-10-22. Prices are integer euro cents. The buffet
// formulas come first (owner's request, 2026-12-11); the drink included in a child's formula is recorded at 0. Every entry still needs the owner's confirmation before
// import (see docs/MENU_TRANSCRIPTION_20261209.md).
//
// Rules used for the transcription:
// - one product per distinct drink: alternatives printed with « / » or listed in
//   parentheses become separate products with the same price, so the bar knows
//   exactly what was ordered (orders have no free-text note);
// - one variant per printed volume; « Format unique » when the menu gives no volume.
//
// Categories follow the cash register the staff already use (screens photographed on
// 2026-08-23). Its prices are older than the printed menu, which therefore wins.
// « caisse » marks drinks that only exist on the register.

export interface MenuVariant { name: string; priceCents: number }
export interface MenuProduct { name: string; variants: MenuVariant[] }
export interface MenuCategory { name: string; products: MenuProduct[] }

export const MENU_SOURCE = 'Carte imprimée (photo du 2026-10-22), catégories de la caisse (photos du 2026-08-23)'

const one = (variant: string, priceCents: number) => [{ name: variant, priceCents }]
const same = (names: string[], variant: string, priceCents: number): MenuProduct[] => names.map(name => ({ name, variants: one(variant, priceCents) }))
const wine = (name: string, half: number | null, bottle: number): MenuProduct => ({
  name, variants: [...(half === null ? [] : [{ name: '37,5 cl', priceCents: half }]), { name: '75 cl', priceCents: bottle }],
})
const SINGLE = 'Format unique'
// Owner's decision (2026-12-11): the child's drink is ordered but adds nothing to the bill.
// The name says « menu enfant » because receipts and order details do not show the category.
const child = (names: string[], variant: string) => same(names.map(name => `${name} (menu enfant)`), variant, 0)
const SIROPS = ['grenadine', 'fraise', 'framboise', 'violette', 'menthe', 'citron', 'pêche', 'mangue'].map(taste => `Sirop à l’eau ${taste}`)
const JUS = ['Jus d’orange', 'Jus d’ananas', 'Jus de pomme', 'Jus de litchi']

// Owner's short names (2026-12-11): E = enfant, M = midi, S = soir (also week-ends and public holidays).
const formula = (name: string, midi: number, soir: number): MenuProduct[] => [
  { name: `${name} M`, variants: one('Midi', midi) }, { name: `${name} S`, variants: one('Soir et week-end', soir) },
]

export const menuBoissons: MenuCategory[] = [
  { name: 'Menu', products: [
    ...formula('Adulte', 1690, 2290),
    ...formula('E -1,40', 1290, 1590),
    ...formula('E -1,20', 590, 690),
  ] },
  { name: 'Boissons', products: [
    { name: 'Eau plate Saint-Amand', variants: [{ name: '50 cl', priceCents: 350 }, { name: '1 L', priceCents: 590 }] },
    { name: 'Evian', variants: one('50 cl', 350) }, // caisse, same key as Saint-Amand 50 cl
    { name: 'Eau gazeuse Saint-Amand', variants: [{ name: '50 cl', priceCents: 390 }, { name: '1 L', priceCents: 650 }] },
    { name: 'Limonade', variants: one('25 cl', 350) },
    ...same(['Perrier', 'Coca-Cola', 'Coca-Cola Light', 'Coca-Cola Zero', 'Coca-Cola Cherry'], '33 cl', 420),
    // Not on the printed menu: the owner sells it by the can at the Coca-Cola price (2026-12-11).
    { name: 'Pepsi', variants: one('Canette 33 cl', 420) },
    ...same(['Sprite', 'Fanta orange', 'Orangina', 'Schweppes Agrum', 'Ice Tea pêche', 'Oasis Tropical', ...JUS], '25 cl', 420),
    { name: 'Capri-Sun', variants: one('25 cl', 300) },
    ...same(SIROPS.map(name => name.replace('Sirop à l’eau', 'Diabolo')), '33 cl', 400),
    ...same(SIROPS, '33 cl', 320),
  ] },
  { name: 'Vins', products: [
    wine('Côtes-du-Rhône rouge', 1190, 1690), wine('Touraine Gamay rouge', 1290, 1790), wine('Bordeaux rouge', 1390, 1890),
    wine('Chinon rouge', 1490, 2090), wine('Saint-Émilion rouge', 1990, 2690),
    { name: 'Coteaux du Ventoux', variants: one('37,5 cl', 1090) }, // caisse
    wine('Côtes-du-Rhône rosé', null, 1690), wine('Cabernet d’Anjou rosé', null, 1890), wine('Chinon rosé', 1490, 2090),
    wine('Tavel rosé', 1690, 2290), wine('Côtes-de-Provence rosé haut de gamme', 1990, 2690), wine('Sancerre rosé', 2090, 3090),
    wine('Muscadet', 1290, 1790), wine('Riesling', 1490, 1990), wine('Bourgogne aligoté', null, 2690),
    ...['rouge', 'rosé', 'blanc'].map(colour => ({ name: `Vin ${colour} en pichet`, variants: [{ name: 'Verre', priceCents: 390 }, { name: '25 cl', priceCents: 590 }, { name: '50 cl', priceCents: 890 }] })),
    { name: 'Champagne brut', variants: one('Bouteille', 5200) },
    { name: 'Saké', variants: one('Bouteille 1 L', 4800) },
  ] },
  { name: 'Apéritifs', products: [
    { name: 'Cocktail maison sans alcool', variants: one('14 cl', 400) },
    { name: 'Cocktail maison avec alcool', variants: one('14 cl', 450) },
    ...same(['Kir vin blanc cassis', 'Kir vin blanc mûre', 'Kir vin blanc pêche', 'Kir pétillant cassis', 'Kir pétillant mûre', 'Kir pétillant pêche'], '14 cl', 450),
    { name: 'Mousseux', variants: one('14 cl', 450) },
    { name: 'Picon vin blanc', variants: one('14 cl', 450) },
    { name: 'Ricard', variants: one('2 cl', 450) },
    ...same(['Porto blanc', 'Porto rouge'], '6 cl', 450),
    ...same(['Martini blanc', 'Martini rouge'], '6 cl', 490),
    ...same(['Suze', 'Muscat', 'Américano'], '6 cl', 450),
    { name: 'Martini Gin', variants: one('8 cl', 650) },
    { name: 'Whisky J&B', variants: one('4 cl', 550) },
    { name: 'Whisky Jack Daniel’s', variants: one('4 cl', 700) },
    ...['Malibu', 'Vodka', 'Pisang Ambon', 'Gin', 'Rhum'].map(name => ({ name, variants: [{ name: '4 cl', priceCents: 500 }, ...['d’orange', 'd’ananas', 'de pomme'].map(juice => ({ name: `18 cl avec jus ${juice}`, priceCents: 720 }))] })),
    { name: 'Coupe de champagne', variants: one('10 cl', 800) },
    { name: 'Kir royal', variants: one('10 cl', 890) },
    ...same(['Piña colada', 'Tequila sunrise', 'Alligator', 'Shark Attack', 'Sex on the Beach', 'Mojito'], SINGLE, 790),
    ...same(['Cocolada', 'Cendrillon', 'Princesse royale', 'Punch aux fruits', 'Pékin Express', 'Mojito virgin'], SINGLE, 690),
  ] },
  { name: 'Digestifs', products: [
    { name: 'Saké Mei Kwei Lu', variants: one('2 cl', 400) },
    ...same(['Baileys', 'Get 27', 'Get 31'], '3 cl', 450),
    { name: 'Cognac', variants: one('3 cl', 650) },
    { name: 'Irish coffee', variants: one('14 cl', 900) },
  ] },
  { name: 'Boissons chaudes', products: [
    ...same(['Café', 'Décaféiné'], SINGLE, 220),
    { name: 'Café noisette', variants: one(SINGLE, 250) },
    { name: 'Café crème', variants: one(SINGLE, 350) },
    { name: 'Chocolat chaud', variants: one(SINGLE, 350) }, // caisse, same key as Café crème
    { name: 'Cappuccino', variants: one(SINGLE, 480) },
    ...same(['Thé jasmin en sachet', 'Thé vert en sachet', 'Thé menthe en sachet', 'Thé citron en sachet', 'Thé fruits rouges en sachet', 'Infusion en sachet'], SINGLE, 220),
    ...same(['Thé jasmin en feuilles', 'Thé vert en feuilles', 'Thé menthe en feuilles'], SINGLE, 390),
  ] },
  { name: 'Bières', products: [
    { name: 'Bière pression Pelforth', variants: [{ name: '25 cl', priceCents: 490 }, { name: '50 cl', priceCents: 890 }] },
    ...same(['1664', 'Leffe', 'Desperados'], '25 cl', 490),
    // 50 cl: caisse only, so this price may be older than the printed menu.
    ...['Monaco', 'Panaché', 'Picon bière'].map(name => ({ name, variants: [{ name: '25 cl', priceCents: name === 'Picon bière' ? 520 : 490 }, { name: '50 cl', priceCents: 850 }] })),
    ...same(['Duvel', 'Bière chinoise Tsingtao', 'Bière japonaise Asahi'], '33 cl', 550),
    { name: 'Bière sans alcool', variants: one('33 cl', 490) },
  ] },
  { name: 'Menu enfant (boisson incluse)', products: [
    ...child(['Capri-Sun', ...SIROPS], 'Inclus · tous les enfants'),
    ...child(['Ice Tea', 'Oasis', 'Pepsi', 'Pepsi Max', 'Fanta', 'Limonade', ...JUS], 'Inclus · enfant de 1 m 21 à 1 m 40'),
  ] },
]
