#!/usr/bin/env node

import { program } from '../lib/program.js';
import purgeDeleted from '../lib/data/purgeDeleted.js';
import logger from '../lib/logger.js';
import { reportCommandError } from '../lib/reportCommandError.js';

program
  .name('pos-cli data purge-deleted')
  .argument('[environment]', 'name of the environment. Example: staging')
  .option('--auto-confirm', 'purge without asking for confirmation')
  .option(
    '--otp-code <otpCode>',
    'two-factor code (or a recovery code) that confirms the purge. Can also be set as POS_PORTAL_OTP_CODE; you are prompted for one when it is missing'
  )
  .action(async (environment, params) => {
    try {
      const result = await purgeDeleted(environment, { otpCode: params.otpCode, autoConfirm: params.autoConfirm });
      if (!result.purged) {
        await logger.Warn('Nothing was purged.');
        return;
      }

      await logger.Success(
        `Purge scheduled for ${result.instance.name}: its soft-deleted records and users are being removed in the background. ` +
        `The request is recorded in the audit log of ${result.portalUrl}.`
      );
    } catch (e) {
      // What the command says itself is printed as it is; two-factor, token and network
      // failures have their own reporter.
      if (e?.name === 'PurgeDeletedError') await logger.Error(e.message, { hideTimestamp: true });
      else await reportCommandError(e);
      process.exit(1);
    }
  });

program.parse(process.argv);
