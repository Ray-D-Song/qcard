/**
 * @format
 */

import React from 'react';
import ReactTestRenderer from 'react-test-renderer';
import App from '../App';

test('renders correctly', async () => {
  let tree: ReactTestRenderer.ReactTestRenderer | undefined;
  await ReactTestRenderer.act(async () => {
    tree = ReactTestRenderer.create(<App />);
    await new Promise((resolve) => setTimeout(resolve, 20));
  });
  expect(tree?.toJSON()).toBeTruthy();
  await ReactTestRenderer.act(async () => {
    tree?.unmount();
  });
});
