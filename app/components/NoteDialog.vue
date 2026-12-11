<script setup lang="ts">
import { NOTE_MAX, noteGroups, readNote, toggleNote, writeNote } from '#shared/restaurant/drink-notes'
// How one drink should be served: ready-made choices, plus a handwritten note.
const props = defineProps<{ name: string; categoryName: string; text: string; quantity: number; max: number; existing: boolean }>()
const emit = defineEmits<{ save: [text: string, quantity: number]; remove: []; close: [] }>()
const dialog = ref<HTMLDialogElement | null>(null)
const groups = noteGroups(props.categoryName)
const initial = readNote(props.text, groups)
const chosen = ref(initial.chosen), free = ref(initial.free), units = ref(props.quantity)
const result = computed(() => writeNote(chosen.value, free.value, groups))
const tooLong = computed(() => result.value.length > NOTE_MAX)
onMounted(() => dialog.value?.showModal())
function save() {
  if (!result.value || tooLong.value) return
  emit('save', result.value, units.value)
}
</script>
<template>
  <dialog ref="dialog" class="choice-dialog note-dialog" aria-labelledby="note-title" @click.self="dialog?.close()" @close="emit('close')">
    <form @submit.prevent="save">
      <div class="choice-head"><h3 id="note-title">Note — {{ name }}</h3><button type="button" class="secondary-button" @click="dialog?.close()">Fermer</button></div>
      <fieldset v-if="max > 1">
        <legend>Pour combien ?</legend>
        <div class="note-units"><button type="button" class="line-button" :disabled="units <= 1" aria-label="Une unité de moins" @click="units--">−</button><output aria-label="Nombre d’unités">{{ units }}</output><button type="button" class="line-button" :disabled="units >= max" aria-label="Une unité de plus" @click="units++">+</button><span>sur {{ max }}</span></div>
      </fieldset>
      <fieldset v-for="group in groups" :key="group.title">
        <legend>{{ group.title }}</legend>
        <div class="note-chips"><button v-for="option in group.options" :key="option" type="button" class="note-chip" :aria-pressed="chosen.includes(option)" @click="chosen = toggleNote(chosen, option, groups)">{{ option }}</button></div>
      </fieldset>
      <label class="note-free"><span>Autre note</span><input v-model="free" type="text" maxlength="60" autocomplete="off" placeholder="Écrire ici…"></label>
      <p v-if="tooLong" role="alert" class="field-error">Note trop longue.</p>
      <div class="note-actions"><button v-if="existing" type="button" class="danger-button" @click="emit('remove')">Supprimer la note</button><button type="submit" :disabled="!result || tooLong">Enregistrer</button></div>
    </form>
  </dialog>
</template>
