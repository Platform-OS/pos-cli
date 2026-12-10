#!/usr/bin/env node

import { program } from '../lib/program.js';
import updateNotifier from 'update-notifier';
import pkg from '../package.json' with { type: 'json' };

const version = pkg.version;

updateNotifier({
  pkg: pkg
}).notify({
  defer: true,
  isGlobal: true
});

program.showHelpAfterError();
program
  .name('pos-cli')
  .version(version, '-v, --version')
  .command('ai', 'configure AI tools (register platformOS MCP servers)')
  .command('archive', 'create an archive only (no deployment)')
  .command('audit', 'check your code for deprecations, recommendations, errors')
  .command('check', 'check Liquid code quality with platformos-check linter')
  .command('clone', 'clone instances')
  .command('constants', 'manage constants')
  .command('data', 'export, import or clean data on instance')
  .command('deploy <environment>', 'deploy code to environment').alias('d')
  .command('dns', 'export, migrate and verify instance domains/DNS between Partner Portals')
  .command('env', 'manage environments')
  .command('exec', 'execute code on instance')
  .command('gui', 'gui for content editor, graphql, logs')
  .command('generate', 'generates files')
  .command('init', 'initialize directory structure')
  .command('logs <environment>', 'display logs and errors').alias('l')
  .command('logsv2', 'display logs and errors').alias('l2')
  .command('lsp', 'start a Language Server Protocol server')
  .command('mcp', 'start the MCP server for AI tools (stdio + HTTP)')
  .command('mcp-config', 'display the MCP server tool configuration')
  .command('migrations', 'manage migrations')
  .command('modules', 'manage modules')
  .command('portal', 'manage Partner Portals this machine is signed in to (personal tokens shared by environments)')
  .command('pull', 'export app data to a zip file')
  .command('sync <environment>', 'update environment on file change').alias('s')
  .command('test', 'run tests on instance')
  .command('uploads', 'manage uploads files')
  .command('fetch-logs', 'fetch logs')
  .parse(process.argv);
