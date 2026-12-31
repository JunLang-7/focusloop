import icon from '../../desktop/resources/icon.png';
import { useEffect, useRef, useState } from 'react';
import {
  Alert,
  AppState,
  Image,
  Linking,
  Platform,
  Pressable,
  ScrollView,
  StatusBar,
  StyleSheet,
  Text,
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
import { connectPhone } from './connection';
import { remind } from './notifications';

const STORAGE = 'focusloop.round';
const PAIRING = 'focusloop.pairing';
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
  return (
    <SafeAreaProvider>
      <SafeAreaView style={s.page}>
        <StatusBar barStyle="light-content" />
        <Timer />
      </SafeAreaView>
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

function Timer() {
  const [now, setNow] = useState(Date.now);
  const timer = useRef<ReturnType<typeof createCompanion> | null>(null);
  const connection = useRef<ReturnType<typeof connectPhone>>(null);
  const [code, setCode] = useState('');
  const [connected, setConnected] = useState(false);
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
      status: setConnected,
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
    if (next && !reading.current) return;
    reading.current = false;
    setScanning(false);
    try {
      if (next) await SecureStore.setItemAsync(PAIRING, next);
      else await SecureStore.deleteItemAsync(PAIRING);
      setCode(next);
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
  const elapsed = now - (round.focusedAt ?? round.openedAt);
  if (scanning)
    return (
      <View style={s.scanner}>
        <Text style={s.title}>扫描电脑上的配对码</Text>
        <Text style={s.note}>电脑和手机连入同一个 Wi-Fi，在电脑首页点「连接手机」。</Text>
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
        <Pressable accessibilityRole="button" onPress={() => void scan()} hitSlop={10}>
          <Text style={s.link}>
            {connected ? '● 已连接电脑' : code ? '离线 · 重新扫码' : '连接电脑'}
          </Text>
        </Pressable>
      </View>
      <View style={s.hero}>
        <Text accessibilityLiveRegion="polite" style={[s.label, overdue && s.warning]}>
          {overdue ? '该开始了' : waiting ? '准备专注' : focused ? '专注中' : '本次已结束'}
        </Text>
        <Text adjustsFontSizeToFit numberOfLines={1} style={s.time}>
          {round.closedAt === null
            ? duration(elapsed)
            : round.focusedAt !== null
              ? duration(round.closedAt - round.focusedAt)
              : '—'}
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
                  : '准备好时，再开始一次。'}
        </Text>
      </View>
      {waiting && (
        <>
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
        </>
      )}
      <Pressable
        accessibilityRole="button"
        style={s.button}
        onPress={() => app.act(waiting ? 'focus' : focused ? 'close' : 'open')}
      >
        <Text style={s.buttonText}>
          {waiting ? '开始专注' : focused ? '结束专注' : '再准备一次'}
        </Text>
      </Pressable>
      {waiting && (
        <Pressable style={s.secondary} onPress={() => app.act('close')}>
          <Text style={s.note}>这次不计时</Text>
        </Pressable>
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
        从打开 FocusLoop 到开始专注，切换应用和锁屏也计时。不会读取其他应用。
      </Text>
      {!!code && (
        <View style={s.section}>
          <Text style={s.note}>
            {connected ? '电脑和手机共用这次计时。' : '正在尝试重连，当前使用本机计时。'}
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

const s = StyleSheet.create({
  page: { flex: 1, backgroundColor: '#10141c' },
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
  title: { fontSize: 18, fontWeight: '600', color: '#f1f5fc' },
  label: { fontSize: 18, color: '#94bfff', fontWeight: '600' },
  hero: { alignItems: 'center', paddingTop: 42, paddingBottom: 14, gap: 10 },
  time: {
    fontSize: 87,
    fontWeight: '500',
    fontVariant: ['tabular-nums'],
    color: '#f5f8ff',
    letterSpacing: -3,
  },
  track: { height: 5, borderRadius: 4, overflow: 'hidden', backgroundColor: '#2a3242' },
  fill: { height: 5, borderRadius: 4, backgroundColor: '#85b0ff' },
  picker: { flexDirection: 'row', gap: 6, marginBottom: 10 },
  choice: {
    flex: 1,
    paddingVertical: 12,
    alignItems: 'center',
    backgroundColor: '#1e2532',
    borderRadius: 12,
  },
  selected: { backgroundColor: '#2a4266' },
  chosen: { color: '#bcdbff', fontWeight: '600', lineHeight: 22 },
  button: {
    alignItems: 'center',
    backgroundColor: '#91bbff',
    borderRadius: 16,
    paddingVertical: 17,
  },
  buttonText: { fontSize: 18, color: '#0c1a33', fontWeight: '700' },
  secondary: { alignItems: 'center', paddingVertical: 10, marginTop: -12 },
  section: { paddingVertical: 20, borderTopColor: '#2a3242', borderTopWidth: 1, gap: 16 },
  note: { fontSize: 14, color: '#a6b2c6', lineHeight: 22 },
  link: { fontSize: 15, color: '#99c2ff', lineHeight: 22 },
  record: { fontSize: 16, color: '#f5f8ff', fontVariant: ['tabular-nums'] },
  warning: { color: '#ffca7a' },
  due: { backgroundColor: '#ffca7a' },
  scanner: { padding: 24, gap: 20, justifyContent: 'center', flex: 1 },
  camera: { width: '100%', aspectRatio: 1, borderRadius: 20, overflow: 'hidden' },
});
