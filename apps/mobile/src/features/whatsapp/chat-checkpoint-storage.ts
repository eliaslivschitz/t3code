import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { WhatsAppAccount } from "@t3tools/contracts/whatsapp";
import {
  AESEncryptionKey,
  AESSealedData,
  aesDecryptAsync,
  aesEncryptAsync,
  CryptoDigestAlgorithm,
  digestStringAsync,
} from "expo-crypto";
import * as SecureStore from "expo-secure-store";
import Storage from "expo-sqlite/kv-store";
import { decodeCheckpoint, type ChatCheckpoint } from "./chat-checkpoint";

export function checkpointBinding(environmentId: EnvironmentId, account: WhatsAppAccount) {
  return JSON.stringify([environmentId, account.sessionId, account.phone]);
}

const pending = new Map<string, Promise<void>>();
function serialized<A>(binding: string, work: () => Promise<A>) {
  const next = (pending.get(binding) ?? Promise.resolve()).then(work);
  const settled = next.then(
    () => undefined,
    () => undefined,
  );
  pending.set(binding, settled);
  void settled.then(() => {
    if (pending.get(binding) === settled) pending.delete(binding);
  });
  return next;
}

export function chatCheckpointStorage(binding: string) {
  const id = () =>
    digestStringAsync(CryptoDigestAlgorithm.SHA256, binding).then(
      (hash) => "t3.whatsapp.summary." + hash,
    );
  return {
    read: () =>
      serialized(binding, async () => {
        const keyId = await id();
        const [encoded, ciphertext] = await Promise.all([
          SecureStore.getItemAsync(keyId),
          Storage.getItem(keyId),
        ]);
        if (!encoded || !ciphertext) return null;
        const key = await AESEncryptionKey.import(encoded, "base64");
        const plain = await aesDecryptAsync(AESSealedData.fromCombined(ciphertext), key);
        return decodeCheckpoint(new TextDecoder().decode(plain));
      }),
    save: (snapshot: ChatCheckpoint) =>
      serialized(binding, async () => {
        const keyId = await id();
        const encoded = await SecureStore.getItemAsync(keyId);
        const key = encoded
          ? await AESEncryptionKey.import(encoded, "base64")
          : await AESEncryptionKey.generate();
        if (!encoded)
          await SecureStore.setItemAsync(keyId, await key.encoded("base64"), {
            keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
          });
        const sealed = await aesEncryptAsync(
          new TextEncoder().encode(JSON.stringify(snapshot)),
          key,
        );
        await Storage.setItem(keyId, await sealed.combined("base64"));
      }),
    clear: () =>
      serialized(binding, async () => {
        const keyId = await id();
        await Promise.all([SecureStore.deleteItemAsync(keyId), Storage.removeItem(keyId)]);
      }),
  };
}
