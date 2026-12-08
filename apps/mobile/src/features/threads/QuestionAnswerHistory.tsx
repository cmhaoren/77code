import type {
  EnvironmentId,
  UserInputAttachmentAnswerPayload,
  UserInputAttachments,
} from "@t3tools/contracts";
import { Image } from "expo-image";
import { Pressable, View } from "react-native";
import { tryOpenExternalUrl } from "../../lib/openExternalUrl";
import { getQuestionAnswerItems } from "@t3tools/client-runtime/work-log/user-input";
import { AppText as Text } from "../../components/ui/AppText";
import { assetImageSource } from "../../lib/assetImageSource";
import { useAssetUrl } from "../../state/assets";

function AnswerFile(props: {
  environmentId: EnvironmentId;
  attachment: UserInputAttachments[string][number];
  variant: "log" | "bubble";
}) {
  const resource = { _tag: "attachment", attachmentId: props.attachment.id } as const;
  const url = useAssetUrl(props.environmentId, resource);
  return (
    <Pressable
      accessibilityRole="link"
      accessibilityLabel={props.attachment.name}
      disabled={!url}
      onPress={() => {
        if (url) void tryOpenExternalUrl(url);
      }}
      className="gap-1"
    >
      {props.attachment.type === "image" && url ? (
        <Image
          source={assetImageSource(props.environmentId, resource, url)}
          cachePolicy="memory-disk"
          style={{ width: 160, height: 96, borderRadius: props.variant === "bubble" ? 10 : 0 }}
          contentFit="contain"
        />
      ) : null}
      <Text
        className={
          props.variant === "bubble"
            ? "text-sm text-user-bubble-foreground underline"
            : "text-sm text-foreground underline"
        }
      >
        {props.attachment.name}
      </Text>
    </Pressable>
  );
}

export function QuestionAnswerHistory(props: {
  environmentId: EnvironmentId;
  answer: UserInputAttachmentAnswerPayload;
  variant?: "log" | "bubble";
}) {
  const variant = props.variant ?? "log";
  const items = getQuestionAnswerItems(props.answer);
  return (
    <View className={variant === "bubble" ? "gap-2.5" : "gap-2"}>
      {items.map((item, index) => (
        <View
          key={item.questionId}
          className={
            variant === "bubble" && index > 0
              ? "gap-1 border-t border-user-bubble-foreground/15 pt-2.5"
              : "gap-1"
          }
        >
          {item.questionText ? (
            <Text
              selectable={variant === "bubble"}
              className={
                variant === "bubble"
                  ? "text-xs leading-snug text-user-bubble-foreground-muted"
                  : "text-sm text-foreground-muted"
              }
            >
              {item.questionText}
            </Text>
          ) : null}
          {item.answerText ? (
            <Text
              selectable={variant === "bubble"}
              className={
                variant === "bubble"
                  ? "text-sm leading-relaxed text-user-bubble-foreground"
                  : "ml-3 text-sm text-foreground-muted"
              }
            >
              {item.answerText}
            </Text>
          ) : null}
          {item.attachments.map((attachment) => (
            <AnswerFile
              key={attachment.id}
              environmentId={props.environmentId}
              attachment={attachment}
              variant={variant}
            />
          ))}
        </View>
      ))}
    </View>
  );
}
