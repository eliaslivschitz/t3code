package com.t3tools.t3code.plus.control;

import com.facebook.react.uimanager.SimpleViewManager;
import com.facebook.react.uimanager.ThemedReactContext;

public final class VoiceTimelineManager extends SimpleViewManager<VoiceTimelineView> {
  @Override
  public String getName() {
    return "T3VoiceTimeline";
  }

  @Override
  protected VoiceTimelineView createViewInstance(ThemedReactContext context) {
    return new VoiceTimelineView(context);
  }

  @Override
  public void onDropViewInstance(VoiceTimelineView view) {
    view.dispose();
    super.onDropViewInstance(view);
  }
}
