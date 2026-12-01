#!/usr/bin/env node
import { channelProduct, loadProductCapability } from '../product-integration.mjs';
const product = channelProduct('host');
const execute = loadProductCapability(product, 'host-provision');
if (!execute) throw new Error('Host 通道缺少产品适配');
await execute();
