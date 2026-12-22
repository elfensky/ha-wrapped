import { api } from './api.ts'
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
  mountSetup(root, api, recap, recap)
  focusTitle()
}

async function start() {
  const isRetry = root.contains(document.activeElement)
  root.replaceChildren(opening('', start))
  if (isRetry) focusTitle()
  try {
    const { ids, stories, status } = await api.recap('week', '')
    // The owner can read and delete stored days also after the last story was removed.
    if (ids.length || stories.length || status.earliest !== null) mountRecap(root, api, setup)
    else mountSetup(root, api, recap)
  } catch (error) {
    root.replaceChildren(opening(messageOf(error), start))
  }
  if (isRetry) focusTitle()
}

openTheme()
void start()
