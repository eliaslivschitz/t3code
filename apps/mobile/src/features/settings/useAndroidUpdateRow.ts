import { useAtomValue } from "@effect/atom-react";
import * as Atom from "effect/reactivity/Atom";
import { useGT } from "gt-react-native";
import { DeviceEventEmitter } from "react-native";

import { subscribeAppActive } from "../../lib/appState";
import {
  hasAndroidUpdateNotice,
  openAndroidControlScreen,
  readAndroidUpdateNotice,
  type AndroidUpdateNotice,
} from "../../lib/native/android-control";

const updateNoticeAtom = Atom.make((get): AndroidUpdateNotice | null => {
  if (!hasAndroidUpdateNotice()) return null;
  let latest = 0;
  const refresh = () => {
    const request = ++latest;
    void readAndroidUpdateNotice()
      .catch(() => null)
      .then((notice) => {
        if (request === latest) get.setSelf(notice);
      });
  };
  const changes = DeviceEventEmitter.addListener("t3UpdateNewsChanged", refresh);
  get.addFinalizer(() => changes.remove());
  get.addFinalizer(subscribeAppActive(refresh));
  refresh();
  return null;
}).pipe(Atom.withLabel("mobile:android-update-notice"));

export function useAndroidUpdateRow() {
  const gt = useGT();
  const notice = useAtomValue(updateNoticeAtom);
  return {
    available: notice?.available === true,
    row: {
      icon: notice?.available ? ("bell.badge" as const) : ("tray.and.arrow.down" as const),
      label: notice?.available ? gt`Update ready` : gt`Updates`,
      value: notice?.detail,
      onPress: () => openAndroidControlScreen("updates"),
    },
  };
}
