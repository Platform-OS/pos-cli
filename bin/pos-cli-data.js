#!/usr/bin/env node

import { program } from '../lib/program.js';

program
  .name('pos-cli data')
  .command('export [environment]', 'export instance data to a json file')
  .command('import [environment]', 'import instance data(from external source) from a json file')
  .command('update [environment]', 'update existing instance data from a json file')
  .command(
    'clean [environment]',
    'remove all stored data in users, models, etc. Execute with caution there is not coming back.'
  )
  .command(
    'purge-deleted [environment]',
    'permanently remove soft-deleted records and users now, instead of 30 days after their deletion'
  )
  .parse(process.argv);

