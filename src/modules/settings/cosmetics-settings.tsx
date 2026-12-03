import { useMemo, useState } from 'react';

import { useTranslations } from 'use-intl';

import { MAX_HSV_PROFILE_BYTES, parseHitScoreVisualizerProfile } from '../../core/replay/hit-score-visualizer-profile';
import {
  DEFAULT_REPLAY_SABER_SETTINGS,
  DEFAULT_VIEWER_SETTINGS,
  type ReplaySaberSettings,
  type ViewerSettings,
} from '../../core/viewer-settings';
import { ColorPicker } from './components/color-picker';
import {
  FoldedSettingsGroup,
  FoldedSettingsSection,
  ResetButton,
  SettingsRow,
  SwitchRow,
} from './components/settings-layout';
import { SaberSettingsControls } from './saber-settings-controls';

import { InputGroup, InputGroupTextarea } from '@/components/ui/input-group';
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { TabsContent } from '@/components/ui/tabs';

interface CosmeticsSettingsProps {
  settings: ViewerSettings;
  environments: readonly { id: string; title: string }[];
  onChange: (settings: ViewerSettings) => void;
}

type ColorSetting = Extract<
  keyof ViewerSettings,
  | 'leftColor'
  | 'rightColor'
  | 'obstacleColor'
  | 'environmentLeftColor'
  | 'environmentRightColor'
  | 'environmentWhiteColor'
  | 'environmentLeftBoostColor'
  | 'environmentRightBoostColor'
  | 'environmentWhiteBoostColor'
>;

type CosmeticSection = 'environment' | 'colors' | 'hsv' | 'sabers';

const cosmeticSections: CosmeticSection[] = ['environment', 'colors', 'hsv', 'sabers'];
const saberSettingKeys = Object.keys(DEFAULT_REPLAY_SABER_SETTINGS) as (keyof ReplaySaberSettings)[];
const colorSettings: ColorSetting[] = [
  'leftColor',
  'rightColor',
  'obstacleColor',
  'environmentLeftColor',
  'environmentRightColor',
  'environmentWhiteColor',
  'environmentLeftBoostColor',
  'environmentRightBoostColor',
  'environmentWhiteBoostColor',
];
const cosmeticSectionsStorageKey = 'chroviewer.settings.cosmetic-sections';

function loadOpenSections() {
  const saved = localStorage.getItem(cosmeticSectionsStorageKey)?.split(',') ?? [];
  return cosmeticSections.filter((section) => saved.includes(section));
}

export function CosmeticsSettings({ settings, environments, onChange }: CosmeticsSettingsProps) {
  const ts = useTranslations('settings');
  const tc = useTranslations('settings.cosmetics');
  const [openSections, setOpenSections] = useState(loadOpenSections);
  const hsvProfile = useMemo(
    () => (settings.hsvProfile.trim() === '' ? null : parseHitScoreVisualizerProfile(settings.hsvProfile)),
    [settings.hsvProfile],
  );

  function update<K extends keyof ViewerSettings>(key: K, value: ViewerSettings[K]) {
    onChange({ ...settings, [key]: value });
  }

  function sectionProps(section: CosmeticSection) {
    return {
      open: openSections.includes(section),
      onOpenChange: (open: boolean) => {
        const next = cosmeticSections.filter((candidate) =>
          candidate === section ? open : openSections.includes(candidate),
        );
        setOpenSections(next);
        localStorage.setItem(cosmeticSectionsStorageKey, next.join(','));
      },
    };
  }

  function sectionReset(title: string, keys: readonly (keyof ViewerSettings)[]) {
    return (
      <ResetButton
        label={ts('resetSetting', { setting: title })}
        disabled={keys.every((key) => settings[key] === DEFAULT_VIEWER_SETTINGS[key])}
        onClick={() => {
          const next = { ...settings };
          for (const key of keys) Object.assign(next, { [key]: DEFAULT_VIEWER_SETTINGS[key] });
          onChange(next);
        }}
      />
    );
  }

  function color(key: ColorSetting) {
    return (
      <SettingsRow
        key={key}
        title={tc(key)}
        control={
          <>
            <ResetButton
              label={ts('resetSetting', { setting: tc(key) })}
              disabled={settings[key] === DEFAULT_VIEWER_SETTINGS[key]}
              onClick={() => {
                update(key, DEFAULT_VIEWER_SETTINGS[key]);
              }}
            />
            <ColorPicker
              label={tc(key)}
              inputLabel={tc('hexColorInput', { setting: tc(key) })}
              value={settings[key]}
              onChange={(value) => {
                update(key, value);
              }}
            />
          </>
        }
      />
    );
  }

  return (
    <TabsContent
      value="cosmetics"
      className="min-h-0 [scrollbar-gutter:stable_both-edges] overflow-y-auto data-[state=inactive]:hidden"
    >
      <div className="px-5 py-5">
        <FoldedSettingsGroup>
          <FoldedSettingsSection title={tc('environment')} {...sectionProps('environment')}>
            <SwitchRow
              id="settings-use-map-environment"
              title={tc('useMapEnvironment')}
              description={tc('useMapEnvironmentDescription')}
              checked={settings.useMapEnvironment}
              onCheckedChange={(useMapEnvironment) => {
                update('useMapEnvironment', useMapEnvironment);
              }}
            />
            <SwitchRow
              id="settings-prefer-replay-environment"
              title={tc('preferReplayEnvironment')}
              description={tc('preferReplayEnvironmentDescription')}
              disabled={settings.useMapEnvironment}
              checked={settings.preferReplayEnvironment}
              onCheckedChange={(preferReplayEnvironment) => {
                update('preferReplayEnvironment', preferReplayEnvironment);
              }}
            />
            <SwitchRow
              id="settings-override-environment"
              title={tc('enableEnvironmentOverride')}
              disabled={settings.useMapEnvironment}
              checked={settings.overrideEnvironment}
              onCheckedChange={(overrideEnvironment) => {
                update('overrideEnvironment', overrideEnvironment);
              }}
            />
            {settings.overrideEnvironment && !settings.useMapEnvironment && (
              <SettingsRow
                title={tc('stage')}
                htmlFor="settings-environment"
                control={
                  <Select
                    value={settings.environmentOverrideId}
                    onValueChange={(environmentOverrideId) => {
                      update('environmentOverrideId', environmentOverrideId);
                    }}
                  >
                    <SelectTrigger id="settings-environment" className="w-44">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectGroup>
                        {environments.map((environment) => (
                          <SelectItem key={environment.id} value={environment.id}>
                            {environment.title}
                          </SelectItem>
                        ))}
                      </SelectGroup>
                    </SelectContent>
                  </Select>
                }
              />
            )}
          </FoldedSettingsSection>
          <FoldedSettingsSection
            title={tc('colors')}
            control={sectionReset(tc('colors'), colorSettings)}
            {...sectionProps('colors')}
          >
            <SwitchRow
              id="settings-prefer-replay-colors"
              title={tc('preferReplayColors')}
              description={tc('preferReplayColorsDescription')}
              checked={settings.preferReplayColors}
              onCheckedChange={(preferReplayColors) => {
                update('preferReplayColors', preferReplayColors);
              }}
            />
            <SwitchRow
              id="settings-custom-colors"
              title={tc('enableColorOverrides')}
              checked={settings.customColors}
              onCheckedChange={(customColors) => {
                update('customColors', customColors);
              }}
            />
            {settings.customColors && colorSettings.filter((key) => !key.startsWith('environment')).map(color)}
            <SwitchRow
              id="settings-prefer-replay-environment-colors"
              title={tc('preferReplayEnvironmentColors')}
              disabled={settings.customEnvironmentColors}
              checked={settings.preferReplayEnvironmentColors}
              onCheckedChange={(preferReplayEnvironmentColors) => {
                update('preferReplayEnvironmentColors', preferReplayEnvironmentColors);
              }}
            />
            <SwitchRow
              id="settings-custom-environment-colors"
              title={tc('customEnvironmentColors')}
              description={tc('customEnvironmentColorsDescription')}
              checked={settings.customEnvironmentColors}
              onCheckedChange={(customEnvironmentColors) => {
                update('customEnvironmentColors', customEnvironmentColors);
              }}
            />
            {settings.customEnvironmentColors &&
              colorSettings.filter((key) => key.startsWith('environment')).map(color)}
          </FoldedSettingsSection>
          <FoldedSettingsSection title={tc('hsv')} {...sectionProps('hsv')}>
            <SwitchRow
              id="settings-custom-hsv"
              title={tc('enableHsvOverride')}
              checked={settings.overrideHsvProfile}
              onCheckedChange={(overrideHsvProfile) => {
                update('overrideHsvProfile', overrideHsvProfile);
              }}
            />
            {settings.overrideHsvProfile && (
              <>
                <SwitchRow
                  id="settings-prefer-replay-hsv"
                  title={tc('preferReplayHsv')}
                  description={tc('preferReplayHsvDescription')}
                  checked={settings.preferReplayHsvProfile}
                  onCheckedChange={(preferReplayHsvProfile) => {
                    update('preferReplayHsvProfile', preferReplayHsvProfile);
                  }}
                />
                <SettingsRow title={tc('hsvProfileInput')} htmlFor="settings-hsv-profile">
                  <InputGroup className="h-auto min-h-20 items-stretch">
                    <InputGroupTextarea
                      id="settings-hsv-profile"
                      className="[field-sizing:fixed] max-h-40 min-h-20 resize-none overflow-auto font-mono text-xs"
                      value={settings.hsvProfile}
                      maxLength={MAX_HSV_PROFILE_BYTES}
                      placeholder={tc('hsvProfilePlaceholder')}
                      spellCheck={false}
                      aria-invalid={hsvProfile?.isErr() === true}
                      onChange={(event) => {
                        update('hsvProfile', event.target.value);
                      }}
                    />
                  </InputGroup>
                  {hsvProfile?.isErr() === true && (
                    <p className="text-destructive text-xs">
                      {tc('hsvProfileInvalid', { reason: hsvProfile.error.message })}
                    </p>
                  )}
                </SettingsRow>
              </>
            )}
          </FoldedSettingsSection>
          <FoldedSettingsSection
            title={tc('sabers')}
            control={sectionReset(tc('sabers'), saberSettingKeys)}
            {...sectionProps('sabers')}
          >
            <div className="flex flex-col gap-4 py-3 pr-3.5">
              <SaberSettingsControls
                settings={settings}
                defaults={DEFAULT_REPLAY_SABER_SETTINGS}
                idPrefix="settings"
                visibilityToggles
                onChange={(patch) => {
                  onChange({ ...settings, ...patch });
                }}
              />
            </div>
          </FoldedSettingsSection>
        </FoldedSettingsGroup>
      </div>
    </TabsContent>
  );
}
