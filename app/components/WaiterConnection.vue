<script setup lang="ts">
defineProps<{ online: boolean; stale: boolean; lastValidAt: string }>()
defineEmits<{ refresh: [] }>()
const time = (value: string) => new Intl.DateTimeFormat('fr-FR', { hour: '2-digit', minute: '2-digit', second: '2-digit' }).format(new Date(value))
</script>
<template>
  <section class="connection-strip" :class="{ 'connection-stale': stale || !online }" aria-label="État de la connexion">
    <div>
      <strong role="status" aria-live="polite" aria-atomic="true">{{ !online ? '⚠ Connexion interrompue' : stale ? '⚠ Données non actualisées' : '● Connecté au service' }}</strong>
      <p v-if="lastValidAt">Dernière mise à jour : <time :datetime="lastValidAt">{{ time(lastValidAt) }}</time></p>
      <p v-else>En attente de la première mise à jour.</p>
      <p v-if="stale || !online">Le dernier état connu des tables peut avoir changé.</p>
    </div>
    <button class="secondary-button" :disabled="!online" @click="$emit('refresh')">Actualiser</button>
  </section>
</template>
