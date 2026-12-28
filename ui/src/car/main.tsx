import { createRoot } from 'react-dom/client'
import '../app/theme.css'
import './car.css'
import { Car } from './Car.tsx'
import * as drive from './drive.ts'

createRoot(document.getElementById('root')!).render(<Car />)

if (import.meta.env.DEV) Object.assign(globalThis, { drive })  // for tests in a browser
