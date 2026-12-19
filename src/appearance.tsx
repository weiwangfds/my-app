import { setColorScheme, signal, Storage, View } from "nsh";
import { t } from "nsh/i18n";
import { Hint, Icon, type IconName } from "./ui/Icon";

export type AppearanceMode = "light" | "dark" | "system";

const APPEARANCE_KEY = "appearance-mode";
const APPEARANCE_OPTIONS: { value: AppearanceMode; icon: IconName }[] = [
  { value: "light", icon: "light" },
  { value: "dark", icon: "dark" },
  { value: "system", icon: "system" },
];

const appearanceLabel = (value: AppearanceMode) =>
  value === "light" ? t("appearance.light") : value === "dark" ? t("appearance.dark") : t("appearance.system");

const appearanceModeLabel = (value: AppearanceMode) =>
  value === "light"
    ? t("appearance.light")
    : value === "dark"
      ? t("appearance.dark")
      : t("appearance.systemLabel");

const appearanceTooltip = (value: AppearanceMode) =>
  value === "light"
    ? t("appearance.lightTooltip")
    : value === "dark"
      ? t("appearance.darkTooltip")
      : t("appearance.systemTooltip");

export const appearanceMode = signal<AppearanceMode>("system");
let appearanceLoaded = false;

export function loadAppearance() {
  if (appearanceLoaded) return;
  appearanceLoaded = true;
  void Storage.getItem(APPEARANCE_KEY)
    .then((raw) => {
      if (raw === "light" || raw === "dark" || raw === "system") {
        appearanceMode.set(raw);
        setColorScheme(raw);
      }
    })
    .catch(() => {});
}

export function setAppearanceMode(mode: AppearanceMode) {
  appearanceMode.set(mode);
  setColorScheme(mode);
  void Storage.setItem(APPEARANCE_KEY, mode).catch(() => {});
}

export function ThemeToggle() {
  return (
    <View
      testID="theme-toggle"
      accessibilityLabel={t("appearance.themeLabel", { mode: appearanceModeLabel(appearanceMode()) })}
      class="border border-border bg-muted/60"
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: 2,
        padding: 3,
        borderRadius: 10,
      }}
    >
      <Each of={APPEARANCE_OPTIONS} key={(option) => option.value}>
        {(option) => {
          const item = option();
          const active = () => appearanceMode() === item.value;
          return (
            <View
              role="button"
              testID={`theme-${item.value}`}
            accessibilityLabel={t("appearance.useTheme", { mode: appearanceLabel(item.value) })}
            accessibilityState={{ selected: active() }}
            tooltip={<Hint label={appearanceTooltip(item.value)} />}
              onPress={() => setAppearanceMode(item.value)}
              class={active() ? "bg-primary" : "bg-transparent"}
              style={{
                width: 28,
                height: 28,
                alignItems: "center",
                justifyContent: "center",
                borderRadius: 7,
                cursor: "pointer",
                transitionProperty: "all",
                transitionDuration: 150,
                transitionTimingFunction: "ease-out",
              }}
              hoverStyle={active() ? undefined : { backgroundColor: "rgba(127,127,127,0.1)" }}
              activeStyle={{ opacity: 0.75, transform: "scale(0.97)" }}
            >
              <Icon name={item.icon} size={15} color={active() ? "inverse" : "muted"} />
            </View>
          );
        }}
      </Each>
    </View>
  );
}
