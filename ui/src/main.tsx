import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './app/theme.css'
import './controls/controls.css'
import { App } from './app/App.tsx'
import { studio } from './core/studio.ts'
import { startTheme } from './core/theme.ts'

startTheme()

createRoot(document.getElementById('root')!).render(<StrictMode><App /></StrictMode>)

if (import.meta.env.DEV) Object.assign(globalThis, { studio })  // to look inside from the console, and for tests in a browser
