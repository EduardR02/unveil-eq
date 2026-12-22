// A small blocking script, so a saved light theme is in place before first paint.
// The page's security policy rules out doing this inline.
import { applyTheme, storedTheme } from './theme'

applyTheme(storedTheme())
