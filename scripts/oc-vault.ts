#!/usr/bin/env node
import { executeOcVaultCli } from "./oc-vault-core.ts";

const exitCode = await executeOcVaultCli(process.argv.slice(2));
process.exitCode = exitCode;
