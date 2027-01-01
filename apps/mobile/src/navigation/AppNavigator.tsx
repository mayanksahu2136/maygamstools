import React from "react";
import { NavigationContainer, DarkTheme } from "@react-navigation/native";
import { createNativeStackNavigator } from "@react-navigation/native-stack";
import { HomeScreen } from "../screens/HomeScreen";
import { ToolScreen } from "../screens/ToolScreen";
import { AuthScreen } from "../screens/AuthScreen";

export type RootStackParamList = {
  Home: undefined;
  Tool: { toolId: string };
  Auth: undefined;
};

const Stack = createNativeStackNavigator<RootStackParamList>();

export function AppNavigator() {
  return (
    <NavigationContainer theme={DarkTheme}>
      <Stack.Navigator
        screenOptions={{
          headerStyle: { backgroundColor: "#0b0b12" },
          headerTintColor: "#ffffff",
          contentStyle: { backgroundColor: "#07070b" },
        }}
      >
        <Stack.Screen name="Home" component={HomeScreen} options={{ title: "MayGamsTools" }} />
        <Stack.Screen name="Tool" component={ToolScreen} options={{ title: "Tool" }} />
        <Stack.Screen name="Auth" component={AuthScreen} options={{ title: "Account" }} />
      </Stack.Navigator>
    </NavigationContainer>
  );
}
