import icon from '../../desktop/resources/icon.png';
import { useEffect, useRef, useState } from 'react';
import {
  Alert,
  Appearance,
  AppState,
  Image,
  Linking,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StatusBar,
  StyleSheet,
  Text,
  useColorScheme,
  View,
} from 'react-native';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import { CameraView, useCameraPermissions } from 'expo-camera';
import * as SecureStore from 'expo-secure-store';
import * as Notifications from 'expo-notifications';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { parsePairing } from '@focusloop/phone-link';
import { PREPARATION_MINUTES, preparationDue, readPreparation } from '@focusloop/shared-types';
import { createCompanion } from './companion';
import { connectPhone, type PhoneStatus } from './connection';
import { remind } from './notifications';
import {
  THEME_OPTIONS,
  palettes,
  readTheme,
  resolveTheme,
  type ThemeColors,
  type ThemePreference,
} from './theme';

const linkTitle = {
  local: '● 已连接电脑 · 局域网',
  relay: '● 已连接电脑 · 跨网络',
  connecting: '正在连接电脑',
  reconnecting: '正在重连电脑',
  offline: '离线 · 重新扫码',
} as const;
const STORAGE = 'focusloop.round';
const PAIRING = 'focusloop.pairing';
const THEME_STORAGE = 'focusloop.theme';
const two = (n: number) => String(n).padStart(2, '0');
function duration(ms: number) {
  const s = Math.floor(Math.max(ms, 0) / 1000);
  return (
    (s >= 3600 ? Math.floor(s / 3600) + ':' : '') + two(Math.floor(s / 60) % 60) + ':' + two(s % 60)
  );
}
function clock(time: number) {
  const d = new Date(time);
  return two(d.getHours()) + ':' + two(d.getMinutes());
}

export default function App() {
  const [preference, setPreference] = useState<ThemePreference | null>(null);
  const [appearanceOpen, setAppearanceOpen] = useState(false);
  const [themeError, setThemeError] = useState(false);
  const themeWrites = useRef(Promise.resolve());
  const system = useColorScheme();
  const selected = preference ?? 'system';
  const scheme = resolveTheme(selected, system);
  const s = themeStyles[scheme];

  useEffect(() => {
    let active = true;
    void AsyncStorage.getItem(THEME_STORAGE).then(
      (raw) => {
        if (active) setPreference(readTheme(raw));
      },
      () => {
        if (active) setPreference('system');
      },
    );
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (preference) Appearance.setColorScheme(preference === 'system' ? 'unspecified' : preference);
  }, [preference]);

  function selectTheme(next: ThemePreference) {
    setPreference(next);
    setThemeError(false);
    const save = themeWrites.current
      .then(() => AsyncStorage.setItem(THEME_STORAGE, next))
      .catch(() => {
        if (themeWrites.current === save) setThemeError(true);
      });
    themeWrites.current = save;
  }

  return (
    <SafeAreaProvider>
      <SafeAreaView style={s.page}>
        <StatusBar barStyle={scheme === 'dark' ? 'light-content' : 'dark-content'} />
        <Timer s={s} onAppearance={preference ? () => setAppearanceOpen(true) : undefined} />
      </SafeAreaView>
      <Modal
        visible={appearanceOpen}
        transparent
        animationType="fade"
        onRequestClose={() => setAppearanceOpen(false)}
      >
        <SafeAreaView style={s.modalBackdrop}>
          <ScrollView contentContainerStyle={s.modalContent} bounces={false}>
            <View style={s.modalCard} accessibilityViewIsModal>
              <View style={s.row}>
                <Text accessibilityRole="header" style={s.title}>
                  显示模式
                </Text>
                <Pressable
                  accessibilityRole="button"
                  onPress={() => setAppearanceOpen(false)}
                  style={s.headerAction}
                >
                  <Text style={s.link}>完成</Text>
                </Pressable>
              </View>
              <View accessibilityRole="radiogroup" style={s.appearanceOptions}>
                {THEME_OPTIONS.map(({ value, label }) => (
                  <Pressable
                    key={value}
                    accessibilityRole="radio"
                    accessibilityState={{ checked: value === selected }}
                    onPress={() => selectTheme(value)}
                    style={[s.appearanceOption, value === selected && s.selected]}
                  >
                    <Text style={value === selected ? s.chosen : s.appearanceLabel}>{label}</Text>
                    {value === selected && (
                      <Text importantForAccessibility="no" style={s.chosen}>
                        ✓
                      </Text>
                    )}
                  </Pressable>
                ))}
              </View>
              {themeError && <Text style={s.warning}>外观设置暂时无法保存。</Text>}
            </View>
          </ScrollView>
        </SafeAreaView>
      </Modal>
    </SafeAreaProvider>
  );
}

// A missing key is a clean install. Never initialize over a failed or incomplete read.
function readable(raw: string | null | undefined): raw is string | null {
  if (raw === null) return true;
  if (!raw) return false;
  try {
    const value = JSON.parse(raw);
    return (
      !!readPreparation(value?.round) &&
      Array.isArray(value.history) &&
      value.history.every(
        (r: { openedAt: number; focusedAt: number } | null) =>
          r &&
          Number.isSafeInteger(r.openedAt) &&
          r.openedAt >= 0 &&
          Number.isSafeInteger(r.focusedAt) &&
          r.focusedAt >= r.openedAt &&
          r.focusedAt < 8_639_999_999_000_000,
      )
    );
  } catch {
    return false;
  }
}

function Timer({
  s,
  onAppearance,
}: {
  s: ReturnType<typeof createStyles>;
  onAppearance?: () => void;
}) {
  const [now, setNow] = useState(Date.now);
  const timer = useRef<ReturnType<typeof createCompanion> | null>(null);
  const connection = useRef<ReturnType<typeof connectPhone>>(null);
  const [code, setCode] = useState('');
  const [link, setLink] = useState<PhoneStatus>('offline');
  const [scanning, setScanning] = useState(false);
  const reading = useRef(false);
  const [permission, ask] = useCameraPermissions();
  const [exact, setExact] = useState(true);
  const [readFailed, setReadFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [storageError, setStorageError] = useState(false);
  const [, refresh] = useState(0);
  useEffect(() => {
    let active = true;
    const checkExact = () => {
      if (Platform.OS === 'android')
        void Notifications.getExactAlarmPermissionsAsync()
          .then((p) => setExact(p.granted))
          .catch(() => setExact(true));
    };
    checkExact();
    void Promise.all([
      AsyncStorage.getItem(STORAGE).catch(() => undefined),
      SecureStore.getItemAsync(PAIRING).catch(() => {
        setStorageError(true);
        return null;
      }),
    ]).then(([raw, key]) => {
      if (!active) return;
      if (!readable(raw)) {
        setReadFailed(true);
        return;
      }
      timer.current = createCompanion(raw, {
        now: Date.now,
        save: (data) => AsyncStorage.setItem(STORAGE, data),
        remind,
        send: (round) => connection.current?.send(round),
        changed: () => {
          if (active) refresh((n) => n + 1);
        },
      });
      setCode(key ?? '');
      refresh((n) => n + 1);
    });
    const interval = setInterval(() => setNow(Date.now()), 1000);
    const listener = AppState.addEventListener('change', (state) => {
      if (state !== 'active') return;
      setNow(Date.now());
      checkExact();
      if (timer.current?.view().round.closedAt === null) timer.current.schedule();
      connection.current?.reconnect();
    });
    return () => {
      active = false;
      clearInterval(interval);
      listener.remove();
    };
  }, [attempt]);
  useEffect(() => {
    const current = timer.current;
    if (!code || !current) return;
    const client = connectPhone(code, {
      current: () => current.view().round,
      receive: current.receive,
      state: setLink,
    });
    connection.current = client;
    return () => {
      connection.current = null;
      client?.close();
    };
  }, [code]);

  async function scan() {
    if (!permission?.granted && !(await ask()).granted) {
      Alert.alert('需要相机权限', '仅在扫描配对码时使用。', [
        { text: '取消' },
        { text: '去设置', onPress: () => void Linking.openSettings() },
      ]);
      return;
    }
    reading.current = true;
    setScanning(true);
  }
  async function pair(next: string) {
    const invitation = parsePairing(next);
    if (next && !reading.current) return;
    if (next && !invitation) {
      reading.current = false;
      setScanning(false);
      Alert.alert('无法识别配对码', '请在电脑首页打开「连接手机」，扫描当前显示的配对码。');
      return;
    }
    reading.current = false;
    setScanning(false);
    if (invitation?.relay) {
      const approved = await new Promise<boolean>((resolve) =>
        Alert.alert(
          '允许跨网络同步？',
          '优先尝试局域网直连。直连失败时，将通过 ' +
            invitation.relay +
            ' 转发加密的计时状态。请核对电脑上显示的地址。',
          [
            { text: '取消', style: 'cancel', onPress: () => resolve(false) },
            { text: '允许', onPress: () => resolve(true) },
          ],
          { cancelable: true, onDismiss: () => resolve(false) },
        ),
      );
      if (!approved) return;
    }
    try {
      if (next) await SecureStore.setItemAsync(PAIRING, next);
      else await SecureStore.deleteItemAsync(PAIRING);
      if (next && next === code) connection.current?.reconnect();
      else {
        connection.current?.close();
        setLink('offline');
        setCode(next);
      }
    } catch {
      Alert.alert('无法更改配对', '请检查手机存储后重试。');
    }
  }

  const app = timer.current;
  if (readFailed)
    return (
      <View style={s.hero}>
        <Text style={s.warning}>暂时无法读取记录，已暂停写入。</Text>
        <Pressable
          accessibilityRole="button"
          style={s.button}
          onPress={() => {
            setReadFailed(false);
            setAttempt((n) => n + 1);
          }}
        >
          <Text style={s.buttonText}>重新读取</Text>
        </Pressable>
      </View>
    );
  if (!app) return <Text style={s.note}>FocusLoop</Text>;
  const { round, history, notifications, saved } = app.view();
  const due = preparationDue(round);
  const waiting = due !== null;
  const overdue = waiting && now >= due;
  const focused = round.closedAt === null && round.focusedAt !== null;
  const skipped = round.openedAt > 0 && round.closedAt !== null && round.focusedAt === null;
  const elapsed = now - (round.focusedAt ?? round.openedAt);
  if (scanning)
    return (
      <View style={s.scanner}>
        <Text style={s.title}>扫描电脑上的配对码</Text>
        <Text style={s.note}>在电脑首页点「连接手机」，选择局域网或跨网络配对。</Text>
        <CameraView
          style={s.camera}
          barcodeScannerSettings={{ barcodeTypes: ['qr'] }}
          onBarcodeScanned={({ data }) => {
            if (!reading.current) return;
            if (!parsePairing(data)) {
              reading.current = false;
              setScanning(false);
              Alert.alert(
                '这不是电脑配对码',
                '请在电脑端 FocusLoop 首页点「连接手机」，再重新扫码。',
                [{ text: '取消' }, { text: '重新扫码', onPress: () => void scan() }],
              );
              return;
            }
            void pair(data);
          }}
        />
        <Pressable
          style={s.button}
          onPress={() => {
            reading.current = false;
            setScanning(false);
          }}
        >
          <Text style={s.buttonText}>取消</Text>
        </Pressable>
      </View>
    );

  return (
    <ScrollView contentContainerStyle={s.scroll}>
      <View style={s.row}>
        <View style={s.brand}>
          <Image source={icon} style={s.icon} />
          <Text style={s.title}>FocusLoop</Text>
        </View>
        <View style={s.headerActions}>
          <Pressable accessibilityRole="button" style={s.headerAction} onPress={() => void scan()}>
            <Text style={s.link}>{code ? linkTitle[link] : '连接电脑'}</Text>
          </Pressable>
          {onAppearance && (
            <Pressable accessibilityRole="button" style={s.headerAction} onPress={onAppearance}>
              <Text style={s.link}>外观</Text>
            </Pressable>
          )}
        </View>
      </View>
      <View style={s.hero}>
        <Text accessibilityLiveRegion="polite" style={[s.label, overdue && s.warning]}>
          {overdue
            ? '该开始了'
            : waiting
              ? '准备专注'
              : focused
                ? '专注中'
                : round.focusedAt !== null
                  ? '本次已结束'
                  : '未开始准备'}
        </Text>
        <Text adjustsFontSizeToFit numberOfLines={1} style={s.time}>
          {round.closedAt === null
            ? duration(elapsed)
            : round.focusedAt !== null
              ? duration(round.closedAt - round.focusedAt)
              : '00:00'}
        </Text>
        <Text style={s.note}>
          {overdue
            ? '放下手机，先做第一步。'
            : waiting
              ? notifications === false
                ? '仅在应用内计时，到点请查看此页。'
                : notifications === null
                  ? '正在设置提醒…'
                  : '从 ' + clock(round.openedAt) + ' 开始计时，' + clock(due) + ' 提醒你'
              : focused
                ? '开始前用了 ' + duration(round.focusedAt! - round.openedAt)
                : round.focusedAt !== null
                  ? '本次专注 · 准备用时 ' + duration(round.focusedAt - round.openedAt)
                  : skipped
                    ? '已取消本轮，准备好时再点「准备专注」。'
                    : '点击「准备专注」后开始计时，将在 ' + round.minutes + ' 分钟后提醒你。'}
        </Text>
      </View>
      {waiting && (
        <View style={s.track}>
          <View
            style={[
              s.fill,
              {
                width: (Math.min(100, Math.max(0, (elapsed * 100) / (round.minutes * 60000))) +
                  '%') as `${number}%`,
              },
              overdue && s.due,
            ]}
          />
        </View>
      )}
      {!focused && (
        <View style={s.picker}>
          {PREPARATION_MINUTES.map((m) => (
            <Pressable
              key={m}
              accessibilityRole="button"
              accessibilityState={{ selected: m === round.minutes }}
              style={[s.choice, m === round.minutes && s.selected]}
              onPress={() => app.act(m)}
            >
              <Text style={m === round.minutes ? s.chosen : s.note}>{m} 分</Text>
            </Pressable>
          ))}
        </View>
      )}
      <Pressable
        accessibilityRole="button"
        style={s.button}
        onPress={() => app.act(waiting ? 'focus' : focused ? 'close' : 'open')}
      >
        <Text style={s.buttonText}>
          {waiting
            ? '开始专注'
            : focused
              ? '结束专注'
              : round.focusedAt !== null
                ? '再准备一次'
                : '准备专注'}
        </Text>
      </Pressable>
      {waiting && (
        <View style={s.secondaryRow}>
          <Pressable style={s.secondary} onPress={() => app.act('restart')}>
            <Text style={s.note}>重新开始</Text>
          </Pressable>
          <Pressable style={s.secondary} onPress={() => app.act('close')}>
            <Text style={s.note}>取消准备</Text>
          </Pressable>
        </View>
      )}
      {notifications === false && (
        <Pressable onPress={() => void Linking.openSettings()}>
          <Text style={s.warning}>系统提醒不可用，点此检查通知权限。</Text>
        </Pressable>
      )}
      {waiting && !exact && (
        <Pressable
          onPress={() =>
            void Notifications.requestExactAlarmPermissionsAsync()
              .then((p) => {
                setExact(p.granted);
                app.schedule();
              })
              .catch(() => Linking.openSettings())
          }
        >
          <Text style={s.link}>安卓可能延迟提醒，点此设置准时提醒。</Text>
        </Pressable>
      )}
      {(!saved || storageError) && (
        <Text style={s.warning}>本地存储不可用，这次记录可能无法保存。</Text>
      )}
      <View style={s.section}>
        <View style={s.row}>
          <Text style={s.title}>专注前用时</Text>
          {!!history.length && (
            <Pressable
              hitSlop={10}
              onPress={() =>
                Alert.alert('清空本机用时记录？', '电脑上的记录会保留。', [
                  { text: '取消' },
                  { text: '清空', style: 'destructive', onPress: () => app.clearHistory() },
                ])
              }
            >
              <Text style={s.note}>清空</Text>
            </Pressable>
          )}
        </View>
        {!history.length && <Text style={s.note}>开始专注后，这里会记下准备了多久。</Text>}
        {history.map((r) => {
          const d = new Date(r.openedAt);
          return (
            <View key={r.openedAt} style={s.row}>
              <Text style={s.note}>
                {d.getMonth() + 1} 月 {d.getDate()} 日 · {clock(r.openedAt)} – {clock(r.focusedAt)}
              </Text>
              <Text style={s.record}>{duration(r.focusedAt - r.openedAt)}</Text>
            </View>
          );
        })}
      </View>
      <Text style={s.note}>
        从点击「准备专注」到开始专注，切换应用和锁屏也计时。不会读取其他应用。
      </Text>
      {!!code && (
        <View style={s.section}>
          <Text style={s.note}>
            {link === 'relay' || link === 'local'
              ? '电脑和手机共用这次计时。'
              : parsePairing(code)?.relay
                ? '正在重试连接。请检查双方网络和电脑中继状态，本机仍可计时。'
                : '请确认手机和电脑能互相访问。若校园网限制直连，请尝试热点，或在已配置中继的电脑上启用跨网络配对后重新扫码。'}
            手机在后台断开连接时，可能仍会收到已安排的提醒。
          </Text>
          <Pressable onPress={() => void pair('')} hitSlop={10}>
            <Text style={s.link}>断开配对</Text>
          </Pressable>
        </View>
      )}
    </ScrollView>
  );
}

function createStyles(colors: ThemeColors) {
  return StyleSheet.create({
    headerActions: { flexDirection: 'row', flexWrap: 'wrap', gap: 12 },
    headerAction: { minHeight: 44, justifyContent: 'center', paddingHorizontal: 4 },
    modalBackdrop: { flex: 1, backgroundColor: colors.scrim },
    modalContent: { flexGrow: 1, justifyContent: 'center', padding: 24 },
    modalCard: {
      alignSelf: 'center',
      width: '100%',
      maxWidth: 400,
      padding: 20,
      borderRadius: 20,
      gap: 12,
      backgroundColor: colors.surface,
      borderWidth: 1,
      borderColor: colors.border,
    },
    appearanceOptions: { gap: 8 },
    appearanceOption: {
      minHeight: 48,
      paddingHorizontal: 14,
      paddingVertical: 12,
      borderRadius: 12,
      backgroundColor: colors.option,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: 8,
    },
    appearanceLabel: { color: colors.text, fontSize: 15, flexShrink: 1 },
    page: { flex: 1, backgroundColor: colors.page },
    scroll: {
      paddingHorizontal: 24,
      paddingTop: 20,
      paddingBottom: 40,
      gap: 18,
      maxWidth: 550,
      width: '100%',
      alignSelf: 'center',
    },
    row: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      alignItems: 'center',
      flexWrap: 'wrap',
      gap: 8,
    },
    brand: { flexDirection: 'row', alignItems: 'center', gap: 8 },
    icon: { width: 30, height: 30 },
    title: { fontSize: 18, fontWeight: '600', color: colors.text },
    label: { fontSize: 18, color: colors.accent, fontWeight: '600' },
    hero: { alignItems: 'center', paddingTop: 42, paddingBottom: 14, gap: 10 },
    time: {
      fontSize: 87,
      fontWeight: '500',
      fontVariant: ['tabular-nums'],
      color: colors.text,
      letterSpacing: -3,
    },
    track: { height: 5, borderRadius: 4, overflow: 'hidden', backgroundColor: colors.border },
    fill: { height: 5, borderRadius: 4, backgroundColor: colors.progress },
    picker: { flexDirection: 'row', gap: 6, marginBottom: 10 },
    choice: {
      flex: 1,
      paddingVertical: 12,
      alignItems: 'center',
      backgroundColor: colors.option,
      borderRadius: 12,
    },
    selected: { backgroundColor: colors.selected },
    chosen: { color: colors.selectedText, fontWeight: '600', lineHeight: 22 },
    button: {
      alignItems: 'center',
      backgroundColor: colors.button,
      borderRadius: 16,
      paddingVertical: 17,
    },
    buttonText: { fontSize: 18, color: colors.onButton, fontWeight: '700' },
    secondaryRow: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', gap: 24 },
    secondary: { alignItems: 'center', minHeight: 44, justifyContent: 'center' },
    section: { paddingVertical: 20, borderTopColor: colors.border, borderTopWidth: 1, gap: 16 },
    note: { fontSize: 14, color: colors.muted, lineHeight: 22 },
    link: { fontSize: 15, color: colors.accent, lineHeight: 22 },
    record: { fontSize: 16, color: colors.text, fontVariant: ['tabular-nums'] },
    warning: { color: colors.warning },
    due: { backgroundColor: colors.warningFill },
    scanner: { padding: 24, gap: 20, justifyContent: 'center', flex: 1 },
    camera: { width: '100%', aspectRatio: 1, borderRadius: 20, overflow: 'hidden' },
  });
}

const themeStyles = { light: createStyles(palettes.light), dark: createStyles(palettes.dark) };
