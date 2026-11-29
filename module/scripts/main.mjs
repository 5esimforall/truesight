// @ts-check
import {api} from '../api-v1.mjs';
import {connectCatalog} from './catalog/api.mjs';
import {createRuntime} from './runtime.mjs';
import {reviewWindowClass} from './review-window.mjs';

/** @type {ReturnType<typeof createRuntime> | undefined} */
let runtime;
Hooks.once('init', () => {
  if (!game.modules || !game.settings) return;
  runtime = createRuntime({game, hooks: Hooks, config: CONFIG});
  const ReviewWindow = reviewWindowClass();
  connectCatalog(runtime, options => new ReviewWindow(options).render({force: true}));
  const mod = game.modules.get('truesight');
  if (mod?.active) mod.api = api;
  game.settings.registerMenu('truesight', 'review', {name: 'TRUESIGHT.Menu.Name', label: 'TRUESIGHT.Menu.Label',
    hint: 'TRUESIGHT.Menu.Hint', icon: 'fas fa-eye', type: ReviewWindow, restricted: true});
});
Hooks.once('ready', () => runtime?.start?.());
