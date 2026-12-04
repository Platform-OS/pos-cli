// A copy of yeoman-environment 8.9.0 (BSD-2-Clause, see LICENSE) without the parts that install
// generators from npm: those pull in fly-import and, through it, @npmcli/arborist, pacote,
// node-gyp and tar. pos-cli registers generators by path and never needs the install.
import Environment from './environment/environment.js';

export { default } from './environment/environment.js';
export const createEnv = (options) => new Environment(options);
