const env = require('jsdoc/env');

const REPOSITORY = 'https://github.com/vaguue/over-the-wire/tree/main';
const RECIPE_LINK = /href="\.\/recipes\/([^"/]+)\.md"/g;
const DIRECTORY_LINK = /href="\.\/(recipes)\/?"/g;

module.exports.handlers = {
  processingComplete() {
    if (typeof env.opts.readme != 'string') {
      return;
    }

    env.opts.readme = env.opts.readme
      .replace(RECIPE_LINK, (link, name) => `href="tutorial-${name}.html"`)
      .replace(DIRECTORY_LINK, (link, directory) => `href="${REPOSITORY}/${directory}"`);
  },
};
