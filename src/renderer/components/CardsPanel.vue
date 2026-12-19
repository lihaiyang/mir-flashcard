<template>
  <div class="fc-root">
    <header class="fc-bar">
      <span class="fc-title">🗂 Cards</span>
      <span class="fc-meta">{{ headline }}</span>
      <span class="fc-spacer"></span>
      <button class="fc-btn" type="button" :disabled="busy" @click="importFromNotes">
        {{ busy ? '导入中…' : '从 note 导入' }}
      </button>
    </header>

    <div class="fc-body">
      <div v-if="error" class="fc-error">⚠ {{ error }}</div>

      <div class="fc-section-title">今日待复习（{{ dueCards.length }}）</div>
      <div v-if="!dueCards.length" class="fc-empty">今天没有到期卡片。</div>
      <div v-for="card in dueCards" :key="card.id" class="fc-due">
        <div class="fc-due-q" @click="toggle(card.id)">
          <span class="fc-caret">{{ openId === card.id ? '▾' : '▸' }}</span>
          <span class="fc-front">{{ card.front }}</span>
          <span v-if="card.tags && card.tags.length" class="fc-tags">{{ card.tags.join(' ') }}</span>
        </div>
        <template v-if="openId === card.id">
          <div class="fc-answer">{{ card.back }}</div>
          <div class="fc-grades">
            <button
              v-for="g in grades"
              :key="g"
              class="fc-btn fc-grade"
              type="button"
              :disabled="busy"
              @click="review(card.id, g)"
            >
              {{ gradeLabel[g] }}
            </button>
          </div>
        </template>
      </div>

      <div class="fc-section-title">全部卡片（{{ cards.length }}）</div>
      <div v-if="!cards.length" class="fc-empty">还没有卡片，先在下面新增一张，或从 note 导入。</div>
      <div v-for="card in cards" :key="card.id" class="fc-row">
        <span class="fc-row-front" :title="card.back">{{ card.front }}</span>
        <span class="fc-row-meta">{{ intervalText(card) }}</span>
        <button class="fc-link-btn" type="button" :disabled="busy" @click="remove(card.id)">删</button>
      </div>

      <div class="fc-section-title">新增卡片</div>
      <div class="fc-field">
        <input
          v-model="newFront"
          class="fc-input"
          type="text"
          placeholder="问题（front）"
          @keydown.enter="addCard"
        />
      </div>
      <div class="fc-field">
        <input
          v-model="newBack"
          class="fc-input"
          type="text"
          placeholder="答案（back）"
          @keydown.enter="addCard"
        />
        <button class="fc-btn fc-btn-primary" type="button" :disabled="!canAdd || busy" @click="addCard">
          添加
        </button>
      </div>

      <div class="fc-section-title">统计</div>
      <div class="fc-stats">
        今日已复习 {{ stats.reviewedToday }} · 总卡数 {{ stats.total }} · 到期 {{ stats.due }}
      </div>

      <div class="fc-section-title">每日投递</div>
      <div class="fc-field">
        <input v-model="form.digestEnabled" type="checkbox" />
        <input v-model="form.digestTime" class="fc-input fc-input-time" type="time" :disabled="!form.digestEnabled" />
        <span class="fc-dim">最多</span>
        <input v-model.number="form.digestLimit" class="fc-input fc-input-num" type="number" min="1" max="50" />
        <span class="fc-dim">张</span>
        <button class="fc-btn" type="button" :disabled="saving" @click="saveSettings">保存</button>
      </div>
      <div class="fc-dim fc-hint">
        到点把到期卡片的问题投递给 Mirai（正文不含答案）；没有到期卡片就不发。
      </div>
    </div>
  </div>
</template>

<script setup>
import { computed, onBeforeUnmount, onMounted, reactive, ref } from 'vue';
import { invoke, notify, onChannel } from '../api';

const DEFAULT_SETTINGS = { digestEnabled: true, digestTime: '09:00', digestLimit: 5 };

const cards = ref([]);
const stats = ref({ reviewedToday: 0, total: 0, due: 0 });
const settings = ref({ ...DEFAULT_SETTINGS });
const grades = ref(['again', 'hard', 'good', 'easy']);
const openId = ref(null);
const busy = ref(false);
const saving = ref(false);
const error = ref('');
const newFront = ref('');
const newBack = ref('');
const nowTs = ref(Date.now());
const form = reactive({ ...DEFAULT_SETTINGS });

const gradeLabel = { again: '重来', hard: '困难', good: '一般', easy: '简单' };

let clockTimer = null;
let loadTimer = null;
let offChannel = null;
let syncedSettingsKey = '';

const dueCards = computed(() => {
  const now = nowTs.value;
  return (cards.value || []).filter((c) => Date.parse(c.dueAt) <= now);
});

const canAdd = computed(() => newFront.value.trim() && newBack.value.trim());

const headline = computed(() => {
  const s = stats.value;
  return `${s.total} 张 · 到期 ${s.due} · 今日已复习 ${s.reviewedToday}`;
});

function intervalText(card) {
  const due = Date.parse(card.dueAt);
  if (!Number.isFinite(due)) return '';
  if (due <= nowTs.value) return '已到期';
  const days = Math.max(1, Math.round((due - nowTs.value) / 86400000));
  return `${days} 天后`;
}

function applyState(next) {
  if (!next) return;
  cards.value = next.cards || [];
  stats.value = next.stats || stats.value;
  if (next.grades?.length) grades.value = next.grades;
  const s = next.settings || DEFAULT_SETTINGS;
  settings.value = s;
  const key = JSON.stringify([s.digestEnabled, s.digestTime, s.digestLimit]);
  if (key !== syncedSettingsKey) {
    syncedSettingsKey = key;
    form.digestEnabled = s.digestEnabled !== false;
    form.digestTime = s.digestTime;
    form.digestLimit = s.digestLimit;
  }
}

async function load() {
  try {
    error.value = '';
    applyState(await invoke('flashcard:state'));
  } catch (err) {
    error.value = err?.message || String(err);
  }
}

function toggle(id) {
  openId.value = openId.value === id ? null : id;
}

async function addCard() {
  if (!canAdd.value || busy.value) return;
  busy.value = true;
  try {
    const res = await invoke('flashcard:add', { front: newFront.value.trim(), back: newBack.value.trim() });
    applyState(res?.state);
    newFront.value = '';
    newBack.value = '';
    notify(res?.created === false ? '这张卡已经存在' : '卡片已添加', res?.created === false ? 'info' : 'success');
  } catch (err) {
    notify(`添加失败：${err?.message || err}`, 'error');
  } finally {
    busy.value = false;
  }
}

async function review(id, grade) {
  if (busy.value) return;
  busy.value = true;
  try {
    const res = await invoke('flashcard:review', { id, grade });
    applyState(res?.state);
    openId.value = null;
    notify(`已评分：${gradeLabel[grade]}`, 'success');
  } catch (err) {
    notify(`评分失败：${err?.message || err}`, 'error');
  } finally {
    busy.value = false;
  }
}

async function remove(id) {
  if (busy.value) return;
  busy.value = true;
  try {
    const res = await invoke('flashcard:remove', id);
    applyState(res?.state);
  } catch (err) {
    notify(`删除失败：${err?.message || err}`, 'error');
  } finally {
    busy.value = false;
  }
}

async function importFromNotes() {
  if (busy.value) return;
  busy.value = true;
  try {
    const res = await invoke('flashcard:import');
    applyState(res?.state);
    notify(
      res?.scanned ? `扫描 ${res.scanned} 张，新增 ${res.added}，跳过重复 ${res.skipped}` : 'note 里没有找到 #card 卡片',
      res?.added ? 'success' : 'info'
    );
  } catch (err) {
    notify(`导入失败：${err?.message || err}`, 'error');
  } finally {
    busy.value = false;
  }
}

async function saveSettings() {
  saving.value = true;
  try {
    applyState(
      await invoke('flashcard:settings:save', {
        digestEnabled: form.digestEnabled,
        digestTime: form.digestTime,
        digestLimit: form.digestLimit
      })
    );
    notify('设置已保存', 'success');
  } catch (err) {
    notify(`保存失败：${err?.message || err}`, 'error');
  } finally {
    saving.value = false;
  }
}

onMounted(async () => {
  await load();
  clockTimer = setInterval(() => {
    nowTs.value = Date.now();
  }, 30000);
  loadTimer = setInterval(() => {
    void load();
  }, 20000);
  offChannel = onChannel('flashcard:changed', () => {
    void load();
  });
});

onBeforeUnmount(() => {
  if (clockTimer) clearInterval(clockTimer);
  if (loadTimer) clearInterval(loadTimer);
  if (typeof offChannel === 'function') offChannel();
});
</script>
