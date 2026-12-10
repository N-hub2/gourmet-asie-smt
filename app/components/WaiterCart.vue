<script setup lang="ts">
import { euro, type CartLine, type Drink } from '../lib/waiter-orders'
const props = defineProps<{ cart: CartLine[]; catalog: Drink[]; locked: boolean; changes: Record<string, number>; unavailable: string[]; total: number }>()
defineEmits<{ remove: [id: string] }>()
const name = (id: string) => props.catalog.find(d => d.variantId === id)
</script>
<template>
  <section class="cart-panel" aria-labelledby="panier-title">
    <div class="section-heading"><h2 id="panier-title">Votre commande</h2><span>{{ cart.length }} / 30 lignes</span></div>
    <p v-if="!cart.length" class="muted">Choisissez une boisson pour commencer.</p>
    <ul class="cart-lines">
      <li v-for="line in cart" :key="line.variantId">
        <div>
          <strong>{{ name(line.variantId)?.productName ?? 'Boisson à vérifier' }}</strong><p>{{ name(line.variantId)?.variantName ?? 'Consultez la demande conservée' }}</p><p>{{ line.quantity }} × {{ euro(line.expectedPriceCents) }}</p>
          <p v-if="changes[line.variantId] !== undefined" class="price-change">Ancien prix : {{ euro(changes[line.variantId]!) }} · Nouveau prix : {{ euro(line.expectedPriceCents) }}</p>
          <p v-if="unavailable.includes(line.variantId)" role="alert">Boisson indisponible</p>
        </div>
        <div class="cart-line-right"><strong>{{ euro(line.quantity * line.expectedPriceCents) }}</strong><button v-if="!locked" class="text-button" :aria-label="`Retirer ${name(line.variantId)?.productName ?? 'la boisson'}`" @click="$emit('remove', line.variantId)">Retirer</button></div>
      </li>
    </ul>
    <div class="cart-total"><span>Total estimé</span><strong>{{ euro(total) }}</strong></div>
    <p class="muted">Le serveur vérifie les prix et confirme le montant à l’envoi.</p>
  </section>
</template>
