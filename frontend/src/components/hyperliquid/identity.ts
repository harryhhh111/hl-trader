import type { HlPairDescriptor, HlPairSnapshot } from '../../lib/types/hyperliquid';

export type SnapshotIdentitySource = Pick<HlPairSnapshot, 'config_revision' | 'pair'>;

/**
 * 快照身份检查（整改 R2）：渲染任何快照数据前必须通过。
 * 比较 config_revision、pair id、network、dex、有序 coins/legs、目标权重、归一化地址。
 */
export function snapshotIdentityMatches(
  snapshot: SnapshotIdentitySource,
  directoryRevision: string,
  descriptor: HlPairDescriptor,
): boolean {
  if (snapshot.config_revision !== directoryRevision) return false;
  const snapPair = snapshot.pair;
  if (snapPair.id !== descriptor.id) return false;
  if (snapPair.network !== descriptor.network) return false;
  if (snapPair.dex !== descriptor.dex) return false;
  if (snapPair.coins?.length !== 2 || descriptor.coins?.length !== 2) return false;
  if (snapPair.coins[0] !== descriptor.coins[0]) return false;
  if (snapPair.coins[1] !== descriptor.coins[1]) return false;
  if ((snapPair.legs == null) !== (descriptor.legs == null)) return false;
  if (descriptor.legs != null) {
    if (snapPair.legs?.length !== 2) return false;
    for (let index = 0; index < 2; index += 1) {
      const actual = snapPair.legs[index];
      const expected = descriptor.legs[index];
      if (actual.kind !== expected.kind || actual.dex !== expected.dex || actual.coin !== expected.coin
        || actual.quote !== expected.quote || actual.token_id?.toLowerCase() !== expected.token_id?.toLowerCase()) return false;
    }
  }
  if (snapPair.target_leg_weights?.length !== 2
    || snapPair.target_leg_weights.some((weight, index) => Number(weight) !== Number(descriptor.target_leg_weights[index]))) return false;
  return (snapPair.account_address ?? '').toLowerCase()
    === (descriptor.account_address ?? '').toLowerCase();
}
