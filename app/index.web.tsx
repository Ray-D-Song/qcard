import 'katex/dist/katex.min.css';
import './global.css';
import './src/lib/i18n';
import { AppRegistry } from 'react-native';
import App from './App';

const appName = 'QCard';
AppRegistry.registerComponent(appName, () => App);

const rootTag = document.getElementById('root');
if (rootTag) {
  AppRegistry.runApplication(appName, {
    initialProps: {},
    rootTag: rootTag as unknown as Parameters<typeof AppRegistry.runApplication>[1]['rootTag'],
  });
}
