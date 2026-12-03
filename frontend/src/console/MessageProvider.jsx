import { createContext, useContext } from "react";
import { ConfigProvider, message } from "antd";
import zhCN from "antd/locale/zh_CN";

const MessageContext = createContext(null);
const theme = { token: { colorPrimary: "#264cc9", colorError: "#b42336", colorText: "#151d34", borderRadius: 9 } };
const button = { autoInsertSpace: false };

function MessageHost({ children }) {
  const [api, holder] = message.useMessage({ maxCount: 3, top: 20 });
  return (
    <MessageContext.Provider value={api}>
      {holder}
      {children}
    </MessageContext.Provider>
  );
}

export function MessageProvider({ children }) {
  const nonce = document.querySelector('meta[name="style-nonce"]')?.nonce;
  return (
    <ConfigProvider locale={zhCN} theme={theme} button={button} csp={nonce ? { nonce } : undefined}>
      <MessageHost>{children}</MessageHost>
    </ConfigProvider>
  );
}

export function useAppMessage() {
  return useContext(MessageContext);
}

export function useDialogMessage(dialog) {
  // A native modal is in the browser's top layer, so its messages need a portal inside it.
  return message.useMessage({ maxCount: 1, top: 20, getContainer: () => dialog.current ?? document.body });
}
