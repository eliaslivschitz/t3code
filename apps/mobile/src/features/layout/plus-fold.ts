import Constants from "expo-constants";
import { Platform } from "react-native";

export const isPlusFold =
  Platform.OS === "android" &&
  Constants.expoConfig?.extra?.appVariant === "plus" &&
  /^SM-F971/i.test(Platform.constants.Model);
