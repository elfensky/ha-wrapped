import { api } from './api.ts'
import { button, el } from './dom.ts'
import { mountRecap, opening } from './recap.ts'
import { mountSetup } from './setup.ts'
import { openTheme } from './theme.ts'
import { messageOf } from './wizard.ts'

const root = document.getElementById('app')!
const focusTitle = () => root.querySelector('h1')?.focus()

function recap() {
  mountRecap(root, api, setup)
  focusTitle()
}

/** The wizard from the recap, with a way back that saves nothing. */
function setup() {
  const stage = el('div')
  root.replaceChildren(button('← Back to the recap', recap, { class: 'back' }), stage)
  mountSetup(stage, api, recap)
  focusTitle()
}

async function start() {
  const isRetry = root.contains(document.activeElement)
  root.replaceChildren(opening('', start))
  if (isRetry) focusTitle()
  try {
    const { ids } = await api.recap('week', '')
    if (ids.length) mountRecap(root, api, setup)
    else mountSetup(root, api, recap)
  } catch (error) {
    root.replaceChildren(opening(messageOf(error), start))
  }
  if (isRetry) focusTitle()
}

openTheme()
void start()
