import CardsPanel from './components/CardsPanel.vue';
import { setPluginContext } from './api';
import './styles.css';

export function activate(ctx) {
  setPluginContext(ctx);

  ctx.panels.registerGlobal({
    id: 'mir-flashcard',
    label: 'Cards',
    subtitle: '知识卡片',
    icon: '🗂',
    order: 48,
    component: CardsPanel
  });

  if (ctx.commands?.register) {
    ctx.commands.register({
      id: 'mir-flashcard.open',
      label: 'Cards: 打开知识卡片面板',
      run: () => {
        ctx.panels.activateGlobal('mir-flashcard');
      }
    });
  }

  ctx.logger.info('mir-flashcard renderer plugin activated');
}

export function deactivate() {
  setPluginContext(null);
}
