/** Ordinary release entry; qualification imports the environment-independent factory. */
import { createElectronBuilderConfig } from './scripts/electron-builder-config.mjs'
import { loadLifyDeployment } from './src/lify-environment.ts'

export { createElectronBuilderConfig }
const { identity } = loadLifyDeployment(process.env)
export default createElectronBuilderConfig({ ...process.env, DSH_DESKTOP_APP_ID: process.env.DSH_DESKTOP_APP_ID ?? identity.appId })
