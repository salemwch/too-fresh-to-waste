import { fireEvent, render, screen } from '@testing-library/react';

import { Switch } from '../switch';

function renderSwitch(props: { checked: boolean; disabled?: boolean }) {
  const onCheckedChange = jest.fn();
  render(
    <>
      <span id='label'>Sending</span>
      <Switch
        checked={props.checked}
        onCheckedChange={onCheckedChange}
        aria-labelledby='label'
        {...(props.disabled !== undefined ? { disabled: props.disabled } : {})}
      />
    </>,
  );
  return { control: screen.getByRole('switch', { name: 'Sending' }), onCheckedChange };
}

describe('Switch', () => {
  it.each([true, false])('asks for the opposite of %s when pressed', checked => {
    const { control, onCheckedChange } = renderSwitch({ checked });
    expect(control).toHaveAttribute('aria-checked', String(checked));
    fireEvent.click(control);
    expect(onCheckedChange).toHaveBeenCalledWith(!checked);
  });

  it('is flat and inert when disabled (DESIGN.md §12)', () => {
    const { control, onCheckedChange } = renderSwitch({ checked: true, disabled: true });
    expect(control).toBeDisabled();
    expect(control).toHaveAttribute('aria-disabled', 'true');
    expect(control.querySelector('[class*="shadow"]')).toBeNull();
    fireEvent.click(control);
    expect(onCheckedChange).not.toHaveBeenCalled();
  });

  it('raises the knob with a shadow when enabled', () => {
    const { control } = renderSwitch({ checked: false });
    expect(control).not.toHaveAttribute('aria-disabled');
    expect(control.querySelector('.shadow-sm')).not.toBeNull();
  });
});
