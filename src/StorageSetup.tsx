import { createMotion, Image, motions, Text, token, View } from "nsh";
import { Input } from "nsh/base";
import appIcon from "../icon.svg";
import { t } from "nsh/i18n";
import { ThemeToggle } from "./appearance";
import { LanguageToggle } from "./i18n";
import { primaryButton, secondaryButton } from "./ui/styles";

export interface StorageSetupProps {
  editing: boolean;
  value: string;
  error: string | null;
  saving: boolean;
  onChange: (value: string) => void;
  onPickFolder: () => void;
  onConfirm: () => void;
  onCancel: () => void;
}

export function StorageSetup(props: StorageSetupProps) {
  const motion = createMotion({ enter: { ...motions.fadeInUp, duration: 220 } });
  return (
    <View
      testID="storage-setup"
      class="bg-background"
      style={{
        ...motion.style,
        flex: 1,
        alignItems: "center",
        justifyContent: "center",
        padding: 24,
      }}
    >
      <View
        class="bg-card border border-border shadow-lg"
        style={{
          width: 680,
          maxWidth: "100%",
          flexDirection: "column",
          gap: 16,
          padding: 24,
          borderRadius: 18,
        }}
      >
        <View
          style={{
            flexDirection: "row",
            alignItems: "flex-start",
            justifyContent: "space-between",
            gap: 12,
            flexWrap: "wrap",
          }}
        >
          <View style={{ flexDirection: "row", alignItems: "center", gap: 12, flex: 1, minWidth: 280 }}>
            <Image src={appIcon} style={{ width: 52, height: 52, borderRadius: 13 }} />
            <View style={{ flex: 1, flexDirection: "column", gap: 4 }}>
              <Text class="text-foreground" style={{ fontSize: 20, fontWeight: "700", letterSpacing: -0.2 }}>
                {props.editing ? t("setup.editTitle") : t("setup.welcomeTitle")}
              </Text>
              <Text class="text-muted-foreground" style={{ fontSize: 12 }}>
                {props.editing ? t("setup.editSubtitle") : t("setup.welcomeSubtitle")}
              </Text>
            </View>
          </View>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
            <LanguageToggle />
            <ThemeToggle />
          </View>
        </View>

        <View style={{ flexDirection: "column", gap: 7 }}>
          <Text class="text-foreground" style={{ fontSize: 12, fontWeight: "600" }}>
            {t("setup.locationLabel")}
          </Text>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
            <Input
              testID="storage-path-input"
              class="text-foreground border border-border bg-background"
              value={props.value}
              onChange={(e) => props.onChange(e.value)}
              onSubmit={() => props.onConfirm()}
              style={{
                flex: 1,
                height: 36,
                paddingLeft: 10,
                paddingRight: 10,
                fontSize: 12,
                borderRadius: 9,
              }}
            />
            <View
              role="button"
              testID="storage-pick-folder"
              accessibilityLabel={t("setup.chooseFolderLabel")}
              onPress={props.onPickFolder}
              class="bg-secondary border border-border"
              style={{ ...secondaryButton, cursor: "pointer" }}
              hoverStyle={{ backgroundColor: "rgba(127,127,127,0.14)" }}
              activeStyle={{ opacity: 0.72, transform: "scale(0.97)" }}
            >
              <Text class="text-secondary-foreground" style={{ fontSize: 12, fontWeight: "600" }}>
                {t("setup.chooseFolder")}
              </Text>
            </View>
          </View>
          <Text class="text-muted-foreground" style={{ fontSize: 11 }}>
            {t("setup.hint")}
          </Text>
        </View>

        {props.error ? (
          <View
            testID="storage-error"
            class="border border-destructive/30 bg-destructive/10"
            style={{
              paddingLeft: 11,
              paddingRight: 11,
              paddingTop: 9,
              paddingBottom: 9,
              borderRadius: 9,
            }}
          >
            <Text class="text-destructive" style={{ fontSize: 12, color: token("destructive") }}>
              {props.error}
            </Text>
          </View>
        ) : null}

        <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          {props.editing ? (
            <View
              role="button"
              testID="storage-cancel"
              accessibilityLabel={t("setup.cancelEditLabel")}
              onPress={props.onCancel}
              class="bg-secondary border border-border"
              style={{ ...secondaryButton, cursor: "pointer" }}
              hoverStyle={{ backgroundColor: "rgba(127,127,127,0.14)" }}
              activeStyle={{ opacity: 0.72, transform: "scale(0.97)" }}
            >
              <Text class="text-secondary-foreground" style={{ fontSize: 12, fontWeight: "600" }}>
                {t("common.cancel")}
              </Text>
            </View>
          ) : null}
          <View
            role="button"
            testID="storage-confirm"
            accessibilityLabel={props.editing ? t("setup.saveLabel") : t("setup.confirmLabel")}
            onPress={props.onConfirm}
            class="bg-primary"
            style={{
              ...primaryButton,
              cursor: props.saving ? "default" : "pointer",
              opacity: props.saving ? 0.6 : 1,
            }}
            hoverStyle={props.saving ? undefined : { opacity: 0.9 }}
            activeStyle={props.saving ? undefined : { transform: "scale(0.97)" }}
          >
            <Text class="text-primary-foreground" style={{ fontSize: 12, fontWeight: "600" }}>
              {props.saving ? t("setup.working") : props.editing ? t("setup.save") : t("setup.confirm")}
            </Text>
          </View>
        </View>
      </View>
    </View>
  );
}
