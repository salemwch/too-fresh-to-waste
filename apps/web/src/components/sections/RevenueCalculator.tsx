'use client';

import { useState } from 'react';
import { IMPACT_PER_BAG } from '@foodwaste/shared';
import { useLocale, useTranslations } from 'next-intl';
import { getLocaleConfig, isValidLocale } from '@/i18n/config';
import { rangeFill } from '@/lib/range-fill';
import { useFormat } from '@/lib/use-format';

interface SliderRowProps {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  /** The unit after a value, plural-aware: "1 bag", "2 bags", "11 كيسًا". */
  unit: (count: number) => string;
  /** Right to left, a range input runs from the right, so its fill must too. */
  rtl: boolean;
  onChange: (v: number) => void;
}

function SliderRow({ label, value, min, max, step, unit, rtl, onChange }: SliderRowProps) {
  const pct = ((value - min) / (max - min)) * 100;

  return (
    <div>
      <div className='flex items-baseline justify-between mb-sm'>
        <p className='text-white/75 text-xs font-bold uppercase tracking-[0.15em]'>{label}</p>
        <div className='flex items-baseline gap-xs'>
          <span className='font-heading text-3xl font-bold text-white tabular-nums leading-none'>
            {value}
          </span>
          <span className='text-white/75 text-sm font-medium'>{unit(value)}</span>
        </div>
      </div>
      <input
        type='range'
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={e => onChange(Number(e.target.value))}
        className='revenue-slider w-full'
        style={{
          background: rangeFill(pct, rtl),
        }}
        aria-label={label}
        aria-valuemin={min}
        aria-valuemax={max}
        aria-valuenow={value}
      />
      <div className='flex justify-between mt-1.5'>
        <span className='text-white/75 text-[10px]'>
          {min}
          {unit(min)}
        </span>
        <span className='text-white/75 text-[10px]'>
          {max}
          {unit(max)}
        </span>
      </div>
    </div>
  );
}

// A projection, not real orders: bags the merchant has not sold yet, so the per-bag
// estimate (`IMPACT_PER_BAG`, from `IMPACT_METHODOLOGY` in packages/shared) and a
// footnote that says "Estimates" in every locale. Every figure about real orders
// (dashboards, store pages, the heroes wall, the app) reads each order line's stored impact.
const CO2_KG_PER_BAG = IMPACT_PER_BAG.co2Kg;
const WATER_L_PER_BAG = IMPACT_PER_BAG.waterLitres;

export default function RevenueCalculator() {
  const t = useTranslations('revenueCalculator');
  const fmt = useFormat();
  const locale = useLocale();
  const rtl = isValidLocale(locale) && getLocaleConfig(locale).direction === 'rtl';
  const [bags, setBags] = useState(10);
  const [price, setPrice] = useState(20);
  const [discount, setDiscount] = useState(60);
  const [days, setDays] = useState(25);

  const bagPrice = (price * (100 - discount)) / 100;
  const revenuePerMonth = bags * bagPrice * days;
  const revenuePerYear = revenuePerMonth * 12;
  const bagsPerYear = bags * days * 12;
  const co2Saved = bagsPerYear * CO2_KG_PER_BAG;
  const waterSaved = bagsPerYear * WATER_L_PER_BAG;
  const co2Label =
    co2Saved >= 1000
      ? `${fmt.decimal(co2Saved / 1000, 1)} ${t('units.tonnes')}`
      : `${fmt.count(Math.round(co2Saved))} ${t('units.kg')}`;
  const waterLabel = `${fmt.compact(Math.round(waterSaved))} ${t('units.litres')}`;

  return (
    <div className='grid grid-cols-1 lg:grid-cols-2 gap-2xl lg:gap-3xl items-start'>
      {/* ── LEFT - Sliders ── */}
      <div className='bg-white/5 border border-white/10 rounded-3xl p-lg lg:p-xl space-y-md'>
        <div>
          <p className='text-white/70 text-[10px] font-bold uppercase tracking-[0.2em] mb-xs'>
            {t('eyebrow')}
          </p>
          <p className='text-white font-heading text-2xl font-bold leading-snug'>{t('title')}</p>
        </div>

        <SliderRow
          label={t('bagsPerDay')}
          value={bags}
          min={1}
          max={50}
          step={1}
          unit={count => ` ${t('units.bags', { count })}`}
          rtl={rtl}
          onChange={setBags}
        />

        <SliderRow
          label={t('productValue')}
          value={price}
          min={1}
          max={100}
          step={1}
          unit={() => ` ${t('units.currency')}`}
          rtl={rtl}
          onChange={setPrice}
        />

        <SliderRow
          label={t('discount')}
          value={discount}
          min={40}
          max={90}
          step={5}
          unit={() => t('units.percent')}
          rtl={rtl}
          onChange={setDiscount}
        />

        <SliderRow
          label={t('daysOpen')}
          value={days}
          min={10}
          max={31}
          step={1}
          unit={count => ` ${t('units.days', { count })}`}
          rtl={rtl}
          onChange={setDays}
        />
      </div>

      {/* ── RIGHT - Results ── */}
      <div className='space-y-lg'>
        {/* Monthly + annual */}
        <div className='bg-white/10 border border-white/10 rounded-3xl p-3xl relative overflow-hidden'>
          {/* coral glow */}

          <p className='text-white/75 text-[10px] font-bold uppercase tracking-widest mb-sm'>
            {t('monthly')}
          </p>
          <div className='flex items-baseline gap-sm mb-sm'>
            <span className='font-heading text-5xl lg:text-6xl font-bold text-white tabular-nums leading-none'>
              {fmt.count(Math.round(revenuePerMonth))}
            </span>
            <span className='text-white/75 text-xl font-normal'>{t('units.currency')}</span>
          </div>
          <p className='text-white/75 text-xs'>
            {/* Two decimals are exact: the price is whole and the discount a multiple of 5%. */}
            {t('formula', { bags, price: fmt.decimal(bagPrice, 2), days })}
          </p>

          <div className='mt-xl pt-xl border-t border-white/10 flex items-baseline justify-between gap-lg'>
            <p className='text-white/75 text-[10px] font-bold uppercase tracking-widest shrink-0'>
              {t('perYear')}
            </p>
            <p className='font-heading text-3xl font-bold text-brand-coral tabular-nums'>
              {fmt.count(Math.round(revenuePerYear))}{' '}
              {/*
                Not coral. The figure above is 28px bold, so it counts as large
                text and clears the 3:1 bar at 3.11 on this ground (#35575A -
                the stacked white tints lift it well off the flat teal). This
                suffix is 18px regular, which is normal text needing 4.5, and
                coral at 80% measured 2.46. It is a unit label, so it does not
                need the accent to do its job.
              */}
              <span className='text-white/75 text-lg font-normal'>{t('units.currency')}</span>
            </p>
          </div>
        </div>

        {/* Impact metrics */}
        {/* Stacked on phones: three padded tiles left about 19px of text at 320px. */}
        <div className='grid grid-cols-1 sm:grid-cols-3 gap-md'>
          <div className='bg-white/5 border border-white/10 rounded-2xl p-lg text-center'>
            <p className='font-heading text-xl font-bold text-white tabular-nums'>
              {fmt.count(Math.round(bagsPerYear))}
            </p>
            <p className='text-white/80 text-[10px] mt-xs leading-tight'>{t('bagsSaved')}</p>
          </div>
          <div className='bg-white/5 border border-white/10 rounded-2xl p-lg text-center'>
            <p className='font-heading text-xl font-bold text-emerald-400 tabular-nums'>
              {co2Label}
            </p>
            <p className='text-white/80 text-[10px] mt-xs leading-tight'>{t('co2')}</p>
          </div>
          <div className='bg-white/5 border border-white/10 rounded-2xl p-lg text-center'>
            <p className='font-heading text-xl font-bold text-sky-300 tabular-nums'>{waterLabel}</p>
            <p className='text-white/80 text-[10px] mt-xs leading-tight'>{t('water')}</p>
          </div>
        </div>

        <p className='text-white/75 text-[10px] text-center leading-relaxed'>{t('footnote')}</p>
      </div>
    </div>
  );
}
