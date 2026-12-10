<script setup lang="ts">
import { computed, ref } from 'vue'
import { euro, type CartLine, type Drink } from '../lib/waiter-orders'
const props = defineProps<{ catalog: Drink[]; cart: CartLine[]; disabled: boolean }>()
defineEmits<{ quantity: [drink: Drink, quantity: number] }>()
const category = ref(''), search = ref('')
const categories = computed(() => [...new Map(props.catalog.map(d => [d.categoryId, d.categoryName])).entries()])
const visible = computed(() => props.catalog.filter(d => (!category.value || d.categoryId === category.value) && `${d.productName} ${d.variantName}`.toLocaleLowerCase('fr-FR').includes(search.value.toLocaleLowerCase('fr-FR'))))
const amount = (id: string) => props.cart.find(l => l.variantId === id)?.quantity ?? 0
</script>
<template>
  <section aria-labelledby="catalogue-title" class="space-y-4">
    <div class="section-heading"><div><p class="eyebrow">Carte des boissons</p><h2 id="catalogue-title">Choisir les boissons</h2></div><span class="muted">30 lignes maximum</span></div>
    <div class="catalog-filters">
      <label>Rechercher une boisson<input v-model="search" type="search" autocomplete="off" placeholder="Nom de la boisson"></label>
      <label>Catégorie<select v-model="category"><option value="">Toutes les catégories</option><option v-for="[id, name] in categories" :key="id" :value="id">{{ name }}</option></select></label>
    </div>
    <p v-if="!catalog.length" class="empty-state">Aucune boisson disponible. Contactez le responsable.</p>
    <p v-else-if="!visible.length" class="empty-state">Aucune boisson ne correspond à votre recherche.</p>
    <ul class="drink-list">
      <li v-for="drink in visible" :key="drink.variantId" class="drink-card">
        <div><small class="muted">{{ drink.categoryName }}</small><h3>{{ drink.productName }}</h3><p>{{ drink.variantName }}</p><strong class="drink-price">{{ euro(drink.priceCents) }}</strong></div>
        <div class="quantity-control" :aria-label="`Quantité pour ${drink.productName}, ${drink.variantName}`">
          <button class="quantity-button" :disabled="disabled || amount(drink.variantId) === 0" :aria-label="`Retirer une unité : ${drink.productName}, ${drink.variantName}`" @click="$emit('quantity', drink, amount(drink.variantId) - 1)">−</button>
          <output :aria-label="`Quantité : ${drink.productName}, ${drink.variantName}`">{{ amount(drink.variantId) }}</output>
          <button class="quantity-button" :disabled="disabled || amount(drink.variantId) >= 30 || (!amount(drink.variantId) && cart.length >= 30)" :aria-label="`Ajouter une unité : ${drink.productName}, ${drink.variantName}`" @click="$emit('quantity', drink, amount(drink.variantId) + 1)">+</button>
        </div>
      </li>
    </ul>
  </section>
</template>
