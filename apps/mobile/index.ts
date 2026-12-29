// Must be imported before registerRootComponent so Android/iOS background GPS task
// is registered at top level even on headless wakeups.
import './src/services/backgroundLocationTask';
import { registerRootComponent } from 'expo';

import App from './App';

// registerRootComponent calls AppRegistry.registerComponent('main', () => App);
// It also ensures that whether you load the app in Expo Go or in a native build,
// the environment is set up appropriately
registerRootComponent(App);
